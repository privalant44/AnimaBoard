const { createVercelHandler } = require('../lib/errorHandler');
const {
  getAnnualBudget,
  getBudgetSettings,
  saveBudgetSettings,
  addExpenseLines,
  deleteExpenseLine,
  importMonthlySalaries,
  createBudgetSimulation,
  deleteBudgetSimulation,
  addSimulationHire,
  deleteSimulationHire,
  getStructureCostEditor,
  saveStructureCosts,
  getProductionPotentialEditor,
  saveProductionPotential,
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
    return res.status(200).json({
      success: true,
      data: await getAnnualBudget(yearFrom(req), new Date(), {
        simulationId: req.query?.simulationId,
      }),
    });
  }
  if (route === 'simulations' && req.method === 'POST') {
    return res.status(200).json({
      success: true,
      data: await createBudgetSimulation(yearFrom(req), req.body || {}),
    });
  }
  const simulationMatch = route.match(/^simulations\/(\d+)$/);
  if (simulationMatch && req.method === 'DELETE') {
    await deleteBudgetSimulation(Number(simulationMatch[1]), yearFrom(req));
    return res.status(200).json({ success: true });
  }
  const hireMatch = route.match(/^simulations\/(\d+)\/hires$/);
  if (hireMatch && req.method === 'POST') {
    return res.status(200).json({
      success: true,
      data: await addSimulationHire(Number(hireMatch[1]), yearFrom(req), req.body || {}),
    });
  }
  const hireDeleteMatch = route.match(/^hires\/(\d+)$/);
  if (hireDeleteMatch && req.method === 'DELETE') {
    await deleteSimulationHire(Number(hireDeleteMatch[1]), yearFrom(req));
    return res.status(200).json({ success: true });
  }
  if (route === 'structure-costs' && req.method === 'GET') {
    return res.status(200).json({
      success: true,
      data: await getStructureCostEditor(yearFrom(req)),
    });
  }
  if (route === 'structure-costs' && req.method === 'POST') {
    return res.status(200).json({
      success: true,
      data: await saveStructureCosts(yearFrom(req), req.body || {}),
    });
  }
  if (route === 'production-potential' && req.method === 'GET') {
    return res.status(200).json({
      success: true,
      data: await getProductionPotentialEditor(yearFrom(req)),
    });
  }
  if (route === 'production-potential' && req.method === 'POST') {
    return res.status(200).json({
      success: true,
      data: await saveProductionPotential(yearFrom(req), req.body || {}),
    });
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
