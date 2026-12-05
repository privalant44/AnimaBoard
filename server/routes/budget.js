const express = require('express');
const { budgetHandler } = require('../../api/budget');

const router = express.Router();

function forward(route = '') {
  return async (req, res, next) => {
    try {
      req.query = { ...(req.query || {}), route };
      await budgetHandler(req, res);
    } catch (error) {
      next(error);
    }
  };
}

router.get('/', forward(''));
router.get('/settings', forward('settings'));
router.post('/settings', forward('settings'));
router.post('/lines', forward('lines'));
router.delete('/lines/:id', (req, res, next) => {
  req.query = { ...(req.query || {}), route: `lines/${req.params.id}` };
  budgetHandler(req, res).catch(next);
});
router.post('/salary-import', forward('salary-import'));

module.exports = router;
