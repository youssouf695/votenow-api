const app = require('./src/app');
const sequelize = require('./src/config/database');
const Payment = require('./src/models/Payment');
const supplementSchema = require('./src/services/commercialSupplementSchema');
const env = require('./src/config/env');
const {
  initializeRateLimits,
  cleanExpiredRateLimits
} = require('./src/middleware/rateLimit');

const {cleanup: cleanPasswordRecoveries}=require('./src/services/passwordRecovery');

const PORT = env.port;
process.on('uncaughtException', (err) => {
  console.error('💥 UNCAUGHT EXCEPTION:', err.message);
  console.error(err.stack);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('💥 UNHANDLED REJECTION at:', promise);
  console.error('Reason:', reason);
  process.exit(1);
});

async function startServer() {
  try {
    await sequelize.authenticate();
    console.log('Connexion à PostgreSQL établie');
    const supplementState=await supplementSchema.inspect();
    const supplementMode=supplementSchema.state(supplementState.columnCount,supplementState.ready);
    if(supplementMode==='incomplete')throw supplementSchema.unavailable();
    Payment.configureCommercialSchema(supplementMode==='ready');
    await sequelize.query('SELECT 1 FROM campaign_applications LIMIT 1'); // scripts/migrate-applications.js --apply
    await sequelize.query('SELECT 1 FROM campaign_setups LIMIT 1'); // scripts/migrate-campaign-setup.js --apply
    await sequelize.query('SELECT 1 FROM transaction_admin_actions LIMIT 1'); // Exécuter scripts/migrate-transactions.js --apply avant démarrage.
    
    // Les changements de schéma doivent être appliqués séparément.
    // Ne pas modifier les tables métier à chaque démarrage.
    
    await initializeRateLimits();
    await cleanExpiredRateLimits();
    await cleanPasswordRecoveries();
    await sequelize.query('DELETE FROM campaign_application_uploads WHERE expires_at<=now()');

    const cleanupTimer = setInterval(() => {
      cleanPasswordRecoveries().catch(()=>console.warn('[password-recovery.cleanup] unavailable'));
      sequelize.query('DELETE FROM withdrawal_authorizations WHERE expires_at < now() - interval \'1 day\'').catch(()=>{});
      sequelize.query('DELETE FROM campaign_application_uploads WHERE expires_at<=now()').catch(()=>{});
      cleanExpiredRateLimits().catch(error => {
        console.error('Nettoyage des limites :', error.message);
      });
    }, 15 * 60 * 1000);

    cleanupTimer.unref();
    const reconcileTimer=setInterval(()=>{
      require('./src/services/paymentProviders/campayReconciliation').sweep()
        .catch(error=>console.warn('[campay.reconcile]',error.original?.code||error.code||'unavailable'));
      require('./src/services/paymentProviders/kpayReconciliation').sweep()
        .catch(error=>console.warn('[kpay.sweep]',error.original?.code||error.code||'unavailable'));
    },30000);
    reconcileTimer.unref();
    let withdrawalSweep=false;
    const withdrawalTimer=setInterval(async()=>{
      if(withdrawalSweep)return;
      withdrawalSweep=true;
      try{
        const results=await Promise.allSettled([
          require('./src/services/withdrawalProcessing').sweep(),
          require('./src/services/withdrawalReview').notify(),
          require('./src/services/financialClaims').notify(),
          require('./src/services/campaignRefund').sweep()
        ]);
        if(results.some(task=>task.status==='rejected'))console.warn('[withdrawal.queue] unavailable');
      }finally{withdrawalSweep=false;}
    },30000);
    withdrawalTimer.unref();

    const server = app.listen(PORT, () => {
      console.log(`🚀 Serveur sur http://localhost:${PORT}`);
    });
    
    server.on('error', (err) => {
      console.error('💥 LISTEN ERROR:', err.message);
      console.error(err.stack);
    });
  } catch (error) {
    console.error('Erreur:', error);
    process.exit(1);
  }
}

startServer();
