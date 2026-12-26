const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const env = require('./config/env');
const { protectSensitiveActions } = require('./middleware/rateLimit');
// Routes 
const authRoutes = require('./routes/authRoutes');
const eventRoutes = require('./routes/eventRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const voteRoutes = require('./routes/voteRoutes');
const withdrawalRoutes = require('./routes/withdrawalRoutes');
const adminRoutes = require('./routes/adminRoutes');
const statsRoutes = require('./routes/statsRoutes');
const subscriptionRoutes = require('./routes/subscriptionRoutes');
const verificationRoutes = require('./routes/verificationRoutes'); // ← AJOUT

const app = express();
// Fixer le nombre de proxys de confiance depuis l’environnement, jamais depuis un en-tête client.
const proxyHops=process.env.TRUST_PROXY_HOPS||'0';
if(!/^[0-3]$/.test(proxyHops))throw new Error('TRUST_PROXY_HOPS invalide (0 à 3).');
app.set('trust proxy',Number(proxyHops));

// Middleware
app.use(helmet());
app.use(cors({
  origin: env.clientUrl,
  credentials: true
}));
app.use(morgan('dev'));
app.use(require('./services/telemetry').server);
// Notification serveur KPay : corps brut indispensable au HMAC.
app.post('/api/payments/webhook', express.raw({ type: 'application/json', limit: '100kb' }), require('./controllers/kpayWebhookController').handleWebhook);
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({
  extended: true,
  limit: '100kb'
}));

app.post('/api/payments/webhook/campay/:environment/:account',require('./services/paymentProviders/campayReconciliation').callback);
app.use('/api', protectSensitiveActions);

app.use('/api/analytics',require('./routes/analyticsRoutes'));
// Routes
app.use('/api/wallet', require('./routes/walletRoutes'));
app.use('/api/auth', authRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/votes', voteRoutes);
app.use('/api/withdrawals', withdrawalRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/users',require('./routes/accountRoutes'));
app.use('/api/partners',require('./routes/partnerRoutes'));
app.use('/api/claims', require('./routes/financialClaimRoutes').organizer);
app.use('/api/conversations',require('./routes/conversationRoutes').organizer);
app.use('/api/contracts', require('./routes/organizerContractRoutes').organizer);
app.use('/api/stats', statsRoutes);
app.use('/api/subscription-plans', subscriptionRoutes);
app.use('/api/verifications', verificationRoutes); // ← AJOUT

// Route de test
app.get('/', (req, res) => {
  res.json({ 
    message: `Bienvenue sur l'API ${env.appName}`,
    version: '1.0.0',
    endpoints: [
      '/api/auth',
      '/api/events',
      '/api/payments',
      '/api/votes',
      '/api/withdrawals',
      '/api/admin',
      '/api/stats',
      '/api/verifications'
    ]
  });
});

module.exports = app;
