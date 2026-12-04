const db = require('../src/config/database');

const role = 'votenow_app';
const mode = process.argv[2];

async function main() {
  if (!['--disable', '--enable'].includes(mode)) {
    throw new Error('Utilisation : node scripts/set-financial-maintenance.js --disable|--enable');
  }

  const [actor] = await db.query(`
    SELECT current_user AS name, r.rolsuper, r.rolcreaterole
    FROM pg_roles r WHERE r.rolname=current_user
  `, { type: db.QueryTypes.SELECT, logging: false });
  if (!actor || actor.name === role || (!actor.rolsuper && !actor.rolcreaterole)) {
    throw new Error('Connexion propriétaire/administrative requise; rôle applicatif inchangé.');
  }

  const [runtime] = await db.query('SELECT rolcanlogin FROM pg_roles WHERE rolname=$1', {
    bind: [role], type: db.QueryTypes.SELECT, logging: false
  });
  if (!runtime) throw new Error('Rôle votenow_app introuvable.');

  if (mode === '--disable') {
    if (runtime.rolcanlogin) await db.query(`ALTER ROLE ${role} NOLOGIN`, { logging: false });
    await db.query(`
      SELECT pg_terminate_backend(pid)
      FROM pg_stat_activity
      WHERE usename=$1 AND pid<>pg_backend_pid()
    `, { bind: [role], logging: false });
  } else if (!runtime.rolcanlogin) {
    await db.query(`ALTER ROLE ${role} LOGIN`, { logging: false });
  }

  const [state] = await db.query(`
    SELECT r.rolcanlogin,
      (SELECT count(*)::int FROM pg_stat_activity WHERE usename=$1 AND pid<>pg_backend_pid()) AS sessions
    FROM pg_roles r WHERE r.rolname=$1
  `, { bind: [role], type: db.QueryTypes.SELECT, logging: false });
  if (mode === '--disable' && (state.rolcanlogin || state.sessions !== 0)) {
    throw new Error('Verrou financier non confirmé : rôle encore connectable ou sessions actives.');
  }
  console.log(mode === '--disable'
    ? `Maintenance DB active; ${state.sessions} session applicative active.`
    : 'Rôle applicatif réactivé; redémarrer uniquement le backend candidat après migration.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => db.close());
