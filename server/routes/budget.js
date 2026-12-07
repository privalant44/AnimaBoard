const express = require('express');
const { formatError } = require('../../lib/errorHandler');
const { budgetHandler } = require('../../api/budget');

const router = express.Router();

function sendBudgetError(res, error) {
  const { statusCode, response } = formatError(error, {
    statusCode: 500,
    message: 'Erreur du module Budget',
  });
  if (!res.headersSent) res.status(statusCode).json(response);
}

function forward(route = '') {
  return async (req, res) => {
    try {
      req.query = { ...(req.query || {}), route };
      await budgetHandler(req, res);
    } catch (error) {
      sendBudgetError(res, error);
    }
  };
}

router.get('/', forward(''));
router.get('/settings', forward('settings'));
router.get('/structure-costs', forward('structure-costs'));
router.post('/structure-costs', forward('structure-costs'));
router.get('/production-potential', forward('production-potential'));
router.post('/production-potential', forward('production-potential'));
router.post('/settings', forward('settings'));
router.post('/lines', forward('lines'));
router.post('/simulations', forward('simulations'));
router.delete('/simulations/:id', (req, res) => {
  req.query = { ...(req.query || {}), route: `simulations/${req.params.id}` };
  budgetHandler(req, res).catch((error) => sendBudgetError(res, error));
});
router.post('/simulations/:id/hires', (req, res) => {
  req.query = { ...(req.query || {}), route: `simulations/${req.params.id}/hires` };
  budgetHandler(req, res).catch((error) => sendBudgetError(res, error));
});
router.delete('/hires/:id', (req, res) => {
  req.query = { ...(req.query || {}), route: `hires/${req.params.id}` };
  budgetHandler(req, res).catch((error) => sendBudgetError(res, error));
});
router.delete('/lines/:id', (req, res) => {
  req.query = { ...(req.query || {}), route: `lines/${req.params.id}` };
  budgetHandler(req, res).catch((error) => sendBudgetError(res, error));
});
router.post('/salary-import', forward('salary-import'));

module.exports = router;
