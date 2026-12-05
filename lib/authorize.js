/**
 * Contrôle d'accès par rôle sur les routes API (après authentification JWT).
 */
const { isAuthEnabled } = require('./microsoftAuth');
const { PERMISSIONS, roleHasAnyPermission } = require('./roles');
const { resolveUserAccess } = require('./userRoles');

/**
 * Permissions requises pour une route API (null = tout utilisateur authentifié).
 * @returns {string[] | null}
 */
function getRequiredPermissions(method, pathname) {
  const path = String(pathname || '');
  const m = (method || 'GET').toUpperCase();

  if (path === '/api/auth/me' || path.startsWith('/api/auth/me')) return null;
  if (path.startsWith('/api/auth/users')) return [PERMISSIONS.USERS_MANAGE];
  if (path.startsWith('/api/auth/role-permissions')) return [PERMISSIONS.USERS_MANAGE];

  if (path.startsWith('/api/pennylane')) return [PERMISSIONS.DATA_FINANCE];
  if (path.startsWith('/api/budget/salary-import')) return [PERMISSIONS.OPS_SYNC];
  if (path.startsWith('/api/budget')) return [PERMISSIONS.TAB_BUDGET];

  // Compte de résultat Pennylane (lecture + sync)
  if (path.includes('income-statement')) {
    if (m === 'POST' && path.includes('sync')) {
      // Sync : droit opérationnel OU finance (commercial peut synchroniser)
      return [PERMISSIONS.OPS_SYNC, PERMISSIONS.DATA_FINANCE];
    }
    return [PERMISSIONS.VIEW_REPORT_INCOME];
  }

  if (path.includes('timesheets') || path.includes('absence-monthly')) {
    return [PERMISSIONS.DATA_TIMESHEETS];
  }

  if (path === '/api/batch-sync/logs' || path.endsWith('/batch-sync/logs')) {
    return [PERMISSIONS.TAB_SETTINGS];
  }

  if (path === '/api/settings/logo' || path.endsWith('/settings/logo')) {
    if (m === 'GET') return null;
    return [PERMISSIONS.TAB_SETTINGS];
  }

  if (path === '/api/batch-sync/status' || path.endsWith('/batch-sync/status') || path === '/status') {
    return [PERMISSIONS.TAB_HOME];
  }

  if (m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE') {
    if (path.includes('/sync') || path === '/api/timesheets-reset' || path.includes('timesheets-reset')) {
      return [PERMISSIONS.OPS_SYNC];
    }
    if (path === '/api/batch-sync/run' || path.endsWith('/batch-sync/run')) {
      return [PERMISSIONS.OPS_SYNC];
    }
    if (path.includes('/api/init-dictionary')) return [PERMISSIONS.OPS_SYNC];
    if (path.includes('/api/data/forecast-times')) return [PERMISSIONS.DATA_WRITE];
    if (path.includes('/api/data/planned-deliveries')) return [PERMISSIONS.DATA_WRITE];
    if (path.includes('/api/data/resources-metadata')) return [PERMISSIONS.DATA_WRITE];
  }

  return null;
}

function accessHasAnyPermission(access, permissions) {
  if (!permissions || permissions.length === 0) return true;
  if (Array.isArray(access?.permissions)) {
    return permissions.some((permission) => access.permissions.includes(permission));
  }
  return roleHasAnyPermission(access?.role, permissions);
}

/**
 * Enrichit req.auth avec role, permissions, roleLabel.
 */
async function attachUserAccess(req) {
  if (!isAuthEnabled() || !req.auth) {
    req.access = null;
    return;
  }
  const access = await resolveUserAccess(req.auth);
  req.access = access;
  req.auth.role = access.role;
  req.auth.permissions = access.permissions;
}

/**
 * Middleware Express : vérifie les permissions de la route.
 */
function authorizeMiddleware(req, res, next) {
  if (!isAuthEnabled()) return next();

  const path = req.path || req.url?.split('?')[0] || '';
  if (!path.startsWith('/api')) return next();

  const required = getRequiredPermissions(req.method, path);
  if (!required) return next();

  const access = req.access || {
    role: req.auth?.role,
    permissions: req.auth?.permissions,
  };
  const role = access.role;
  if (!role) {
    return res.status(403).json({
      success: false,
      error: 'Accès refusé',
      errorDetail: 'Profil utilisateur non résolu',
    });
  }

  if (!accessHasAnyPermission(access, required)) {
    return res.status(403).json({
      success: false,
      error: 'Accès refusé',
      errorDetail: `Permission requise : ${required.join(' ou ')}`,
      role,
    });
  }

  return next();
}

module.exports = {
  getRequiredPermissions,
  accessHasAnyPermission,
  attachUserAccess,
  authorizeMiddleware,
};
