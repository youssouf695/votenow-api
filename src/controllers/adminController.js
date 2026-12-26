const {publicationFailure,publicationMessage}=require('../services/organizerContracts');
const { User, Event, Payment, Withdrawal, Vote, Candidate, Commission, KpayOperation } = require('../models');
const sequelize = require('../config/database'); // ✅ import direct
const { Op } = require('sequelize');
const { validationResult } = require('express-validator');
const review = require('../services/withdrawalReview');
const withdrawalScope = require('../services/withdrawalScope');
const commissionAdjusted = require('../services/commissionAdjusted');
const { changeLocked: changeCommissionLocked } = require('../services/campaignCommission');
const { campaignVotePrice } = require('../services/campaignVotePrice');
const campaignControl = require('../services/campaignControl');
const campaignRefund = require('../services/campaignRefund');
const accountAccess = require('../services/accountAccess');


// ==================== DASHBOARD ADMIN ====================
exports.getDashboard = async (req, res) => {
  try {
    const [
      totalUsers, totalOrganizers, totalAdmins,
      totalEvents, activeEvents, draftEvents, closedEvents
    ] = await Promise.all([
      User.count(),
      User.count({ where: { role: 'organizer' } }),
      User.count({ where: { role: 'admin' } }),
      Event.count(),
      Event.count({ where: { status: 'active' } }),
      Event.count({ where: { status: 'draft' } }),
      Event.count({ where: { status: 'closed' } })
    ]);

    const finances = await Payment.findOne({
      where: { status: 'success' },
      attributes: [
        [sequelize.fn('SUM', sequelize.col('amount_fcfa')),       'total_collected'],
        [sequelize.fn('SUM', sequelize.col('commission_amount')), 'total_commission']
      ],
      raw: true
    });

    const [{corrected: moved}] = await sequelize.query(`SELECT coalesce(sum(c.adjustment_fcfa),0) AS corrected FROM campaign_commission_changes c WHERE ${commissionAdjusted.kept('c')}`, {type: sequelize.QueryTypes.SELECT});
    const corrected = Number(moved);

    const [pendingWithdrawals, pendingWithdrawalsAmount, totalVotes] = await Promise.all([
      Withdrawal.count({ where: { status: 'pending', [Op.and]: [withdrawalScope.excludePlatform()] } }),
      Withdrawal.sum('amount_fcfa', { where: { status: 'pending', [Op.and]: [withdrawalScope.excludePlatform()] } }),
      Vote.sum('quantity')
    ]);

    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const [newUsers, newEvents] = await Promise.all([
      User.count({ where: { created_at: { [Op.gte]: thirtyDaysAgo } } }),
      Event.count({ where: { created_at: { [Op.gte]: thirtyDaysAgo } } })
    ]);

    res.json({
      users: {
        total:            totalUsers,
        organizers:       totalOrganizers,
        admins:           totalAdmins,
        new_last_30days:  newUsers
      },
      events: {
        total:            totalEvents,
        active:           activeEvents,
        draft:            draftEvents,
        closed:           closedEvents,
        new_last_30days:  newEvents
      },
      finances: {
        total_collected:  Number(finances?.total_collected  || 0),
        total_commission: Number(finances?.total_commission || 0) + corrected,
        platform_revenue: Number(finances?.total_commission || 0) + corrected,
        pending_withdrawals: {
          count:  pendingWithdrawals,
          amount: pendingWithdrawalsAmount || 0
        }
      },
      votes: { total: totalVotes || 0 },
      timestamp: new Date()
    });

  } catch (error) {
    console.error('Erreur getDashboard:', error.message);
    res.status(500).json({ error: error.message });
  }
};


// ==================== GESTION UTILISATEURS ====================

exports.getUsers = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
    const { page = 1, limit = 20, role, search, verified, suspended, deleted } = req.query;
    const offset = (page - 1) * parseInt(limit);

    const where = {};
    if (role)                     where.role        = role;
    if (verified !== undefined)   where.is_verified = verified === 'true';

    if (suspended==='true'||suspended==='false') {
      where[Op.and]=sequelize.literal(`${suspended==='false'?'NOT ':''}EXISTS
        (SELECT 1 FROM user_restrictions r WHERE r.user_id="User".id AND r.suspended AND r.level<>'deleted')`);
    }
    if (search) {
      where[Op.or] = [
        { email:     { [Op.iLike]: `%${search}%` } },
        { full_name: { [Op.iLike]: `%${search}%` } },
        { phone:     { [Op.iLike]: `%${search}%` } }
      ];
    }

    // Les comptes supprimés restent en base ; ils n'apparaissent que sur demande.
    where[Op.and]=[where[Op.and]||{},sequelize.literal(`${deleted==='true'?'':'NOT '}EXISTS
      (SELECT 1 FROM user_restrictions r WHERE r.user_id="User".id AND r.suspended AND r.level='deleted')`)];
    const users = await User.findAndCountAll({
      where,
      attributes: { exclude: ['password_hash'], include:[[sequelize.literal(`coalesce(${accountAccess.sqlAccess('"User".id')},'active')`),'access'],[sequelize.literal(
        '(EXISTS (SELECT 1 FROM user_restrictions r WHERE r.user_id="User".id AND r.suspended))'),'suspended']] },
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit: parseInt(limit),
      offset
    });

    res.json({
      total:      users.count,
      page:       parseInt(page),
      totalPages: Math.ceil(users.count / parseInt(limit)),
      users:      users.rows
    });

  } catch (error) {
    console.error('Erreur getUsers:', error.message);
    res.status(500).json({ error: error.message });
  }
};


exports.getUserDetails = async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await User.findByPk(userId, {
      attributes: { exclude: ['password_hash'] },
      include: [
        {
          model: Event,
          as: 'events',
          limit: 10,
          order: [['created_at', 'DESC']],
          required: false
        },
        {
          model: Withdrawal,
          as: 'withdrawals',
          where: { [Op.and]: [withdrawalScope.excludePlatform()] },
          limit: 10,
          order: [['requested_at', 'DESC']],
          required: false
        }
      ]
    });

    if (!user) {
      return res.status(404).json({ error: 'Utilisateur non trouvé' });
    }

    const corrections = `(SELECT coalesce(sum(c.adjustment_fcfa),0) FROM campaign_commission_changes c JOIN events x ON x.id=c.event_id WHERE x.organizer_id=$1 AND ${commissionAdjusted.kept('c')})`;
    const [totals] = await sequelize.query(`
      SELECT
       (SELECT count(*) FROM events WHERE organizer_id=$1) AS total_events,
       coalesce(sum(p.amount_fcfa),0) AS total_collected,
       coalesce(sum(p.net_to_organizer),0)-${corrections} AS organizer_revenue,
       coalesce(sum(p.commission_amount),0)+${corrections} AS commissions,
       (SELECT coalesce(sum(amount_fcfa),0) FROM withdrawals w WHERE organizer_id=$1 AND status='done' AND ${withdrawalScope.notPlatform('w')}) AS total_withdrawn,
       (SELECT coalesce(sum(amount_fcfa),0) FROM withdrawals w WHERE organizer_id=$1 AND status IN ('pending','processing') AND ${withdrawalScope.notPlatform('w')}) AS reserved,
       (SELECT balance_fcfa FROM wallet_accounts WHERE user_id=$1) AS card_balance
      FROM payments p JOIN events e ON e.id=p.event_id WHERE e.organizer_id=$1 AND p.status='success'
    `,{bind:[userId],type:sequelize.QueryTypes.SELECT});
    res.json({
      user,
      stats: {
        ...totals,
        total_events: Number(totals.total_events),
        current_balance: user.balance_fcfa
      }
    });

  } catch (error) {
    console.error('Erreur getUserDetails:', error.message);
    res.status(500).json({ error: error.message });
  }
};


exports.updateUser = async (req, res) => {
  try {
    if (!validationResult(req).isEmpty()) return res.status(400).json({ error: 'Informations invalides.' });
    const { userId } = req.params;
    const { role, is_verified, balance_fcfa, full_name, email, phone, password } = req.body;

    const user = await User.findByPk(userId);
    if (!user) {
      return res.status(404).json({ error: 'Utilisateur non trouvé' });
    }

    // Un solde ne change que par un paiement, un retrait ou une correction tracée.
    if (balance_fcfa !== undefined) return res.status(400).json({ error: 'Le solde ne se modifie pas directement.' });
    // Les accès d'un administrateur, y compris les siens, ne changent que par son profil (mot de passe actuel exigé) ou « mot de passe oublié ».
    if (user.role === 'admin' && [role, email, password].some(value => value !== undefined))
      return res.status(403).json({ error: 'Les accès d’un administrateur ne peuvent pas être modifiés ici.' });

    const updates = {};
    if (role !== undefined) updates.role = role;
    if (is_verified !== undefined) updates.is_verified = [true, 1, 'true', '1'].includes(is_verified);
    if (full_name !== undefined) updates.full_name = full_name;
    if (email !== undefined) updates.email = email;
    if (phone !== undefined) updates.phone = phone;
    
    // Si un nouveau mot de passe est fourni, le hasher
    if (password !== undefined && password.trim() !== '') {
      const bcrypt = require('bcryptjs');
      updates.password_hash = await bcrypt.hash(password, 12);
    }
    // Les sessions déjà ouvertes tombent dès que l'adresse ou le mot de passe change.
    if (updates.password_hash || (updates.email && updates.email !== user.email)) updates.auth_version = (user.auth_version || 0) + 1;

    // Chaque changement d'accès laisse une trace, sans l'adresse ni le mot de passe.
    const traces = [
      updates.role && updates.role !== user.role && [updates.role === 'admin' ? 'ACCOUNT_PROMOTED' : 'ACCOUNT_DEMOTED', 'Rôle modifié'],
      updates.is_verified !== undefined && updates.is_verified !== Boolean(user.is_verified) && [updates.is_verified ? 'ACCOUNT_VERIFIED' : 'ACCOUNT_UNVERIFIED', 'Vérification modifiée'],
      updates.email && updates.email !== user.email && ['ACCOUNT_EMAIL_CHANGED', 'Adresse e-mail modifiée'],
      updates.password_hash && ['ACCOUNT_PASSWORD_CHANGED', 'Mot de passe modifié']
    ].filter(Boolean);
    await sequelize.transaction(async transaction => {
      await user.update(updates, { transaction });
      for (const [action, reason] of traces) await campaignControl.log(req.user, action, 'account', user.id, reason, {}, transaction);
    });

    res.json({
      message: 'Utilisateur mis à jour avec succès',
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        is_verified: user.is_verified,
        balance: user.balance_fcfa
      }
    });
  } catch (error) {
    console.error('Erreur updateUser:', error);
    res.status(500).json({ error: error.message });
  }
};
const control = action => async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json(await action(req)); }
  catch (error) {
    if (!error.status) console.error('[admin.control]', error.original?.code || error.message);
    res.status(error.status || 503).json({ error: error.status ? error.message : 'Action temporairement indisponible.', ...(error.status && error.code ? { code: error.code } : {}) });
  }
};
// Le compte est clos et ses campagnes retirées ; aucune donnée n'est effacée.
exports.accountControl = control(req => campaignControl.actOnAccount(req.user, req.params.userId, req.body || {}));
exports.getCampaignControl = control(req => campaignControl.detail(req.params.eventId));
exports.campaignControl = control(req => campaignControl.act(req.user, req.params.eventId, req.body || {}));
exports.getRefundTransfers = control(req => campaignRefund.transfers(req.params.eventId, req.query));


// ==================== GESTION ÉVÉNEMENTS ====================

exports.getAllEvents = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
    const { page = 1, limit = 20, status, search, organizer_id, archived } = req.query;
    const offset = (page - 1) * parseInt(limit);

    const where = {};
    const hidden = state => sequelize.literal(`EXISTS (SELECT 1 FROM campaign_controls cc WHERE cc.event_id="Event".id AND cc.state='${state}')`);
    if (status === 'deleted') where[Op.and] = [hidden('deleted')];
    else {
      where[Op.and] = [sequelize.literal(campaignControl.VISIBLE('"Event"'))];
      if (status === 'disabled') where[Op.and].push({ status: 'paused' });
      else if (status) where.status = status;
    }
    if (organizer_id) where.organizer_id = organizer_id;
    if (archived === 'true') where.archived_at = { [Op.ne]: null };
    if (archived === 'false') where.archived_at = null;
    if (search) {
      where[Op.or] = [
        { title:       { [Op.iLike]: `%${search}%` } },
        { slug:        { [Op.iLike]: `%${search}%` } },
        { description: { [Op.iLike]: `%${search}%` } }
      ];
    }

    const events = await Event.findAndCountAll({
      where,
      include: [{
        model: User,
        as: 'organizer',       // ✅ alias correct
        attributes: ['id', 'full_name', 'email']
      }],
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit: parseInt(limit),
      offset
    });

    const controls = await campaignControl.forEvents(events.rows.map(row => row.id));
    for (const row of events.rows) row.setDataValue('control', controls.get(row.id) || null);
    res.json({
      total:      events.count,
      page:       parseInt(page),
      totalPages: Math.ceil(events.count / parseInt(limit)),
      events:     events.rows
    });

  } catch (error) {
    console.error('Erreur getAllEvents:', error.message);
    res.status(500).json({ error: error.message });
  }
};

exports.getEventDetails = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  try {
    const event = await Event.findByPk(req.params.eventId, {
      attributes: ['id', 'organizer_id', 'slug', 'title', 'description', 'status', 'archived_at', 'created_at',
        'starts_at', 'ends_at', 'vote_price_fcfa', 'total_votes', 'total_collected'],
      include: [{ model: User, as: 'organizer', attributes: ['id', 'full_name', 'email', 'role'] }]
    });
    if (!event) return res.status(404).json({ error: 'Campagne introuvable' });
    event.setDataValue('control', (await campaignControl.forEvents([event.id])).get(event.id) || null);
    const bind=[event.id], options={bind,type:sequelize.QueryTypes.SELECT};
    const supplementSchema=require('../services/commercialSupplementSchema');
    const supplementState=await supplementSchema.inspect();
    const supplementMode=supplementSchema.state(supplementState.columnCount,supplementState.ready);
    if(supplementMode==='incomplete')throw supplementSchema.unavailable();
    const supplementSchemaReady=supplementMode==='ready';
    const supplementColumn=supplementSchemaReady?'coalesce(sum(commercial_supplement_amount),0)':'0::bigint';
    const [[finance],candidates,contracts]=await Promise.all([
      sequelize.query(`SELECT coalesce(sum(net_to_organizer),0)-${commissionAdjusted('$1')} AS organizer_revenue,
        coalesce(sum(commission_amount),0)+${commissionAdjusted('$1')} AS commissions,
        ${supplementColumn} AS commercial_supplements
        FROM payments WHERE event_id=$1 AND status='success'`,options),
      sequelize.query(`SELECT id,name,number,vote_count,is_active,count(*) OVER() AS total FROM candidates
        WHERE event_id=$1 ORDER BY vote_count DESC,number NULLS LAST,id LIMIT 25 OFFSET $2`,
        {...options,bind:[event.id,(Math.max(1,Math.min(10000,parseInt(req.query.candidate_page,10)||1))-1)*25]}),
      sequelize.query(`SELECT id,title,version,status FROM organizer_contracts WHERE event_id=$1 ORDER BY version DESC LIMIT 20`,options)
    ]);
    return res.set('Cache-Control','no-store').json({event,finance,candidates,contracts});
  } catch (error) {
    console.error('Erreur détail campagne admin', { code: error.original?.code });
    return res.status(503).json({ error: 'Campagne temporairement indisponible' });
  }
};

exports.updateEvent = async (req, res) => {
  try {
    const { eventId } = req.params;
    const { status, commission_rate, vote_price_fcfa, commission_reason, reason } = req.body;
    const event = await sequelize.transaction(async transaction => {
      const locked = await Event.findByPk(eventId, {transaction, lock: transaction.LOCK.UPDATE});
      const fail = (message, status) => Object.assign(new Error(message), {status});
      if (!locked) throw fail('Événement non trouvé',404);
      if (locked.archived_at) throw fail('Campagne archivée : historique conservé, modification interdite.',409);
      if (status === 'draft' && locked.status !== 'draft') {
        throw fail('Une campagne déjà publiée peut être mise en pause ou clôturée, pas remise en création.',409);
      }
      if (status === 'active') {
        const [unfinished] = await sequelize.query('SELECT event_id FROM campaign_setups WHERE event_id=:id AND published_at IS NULL',{
          replacements:{id:locked.id},transaction
        });
        if (unfinished.length) throw fail('Le parcours de création doit être terminé avant publication.',409);
        if (locked.status === 'draft') throw fail('La publication doit être effectuée par le parcours de création de la campagne.',409);
      }
      const updates = {};
      if (status !== undefined) updates.status = status;
      if (vote_price_fcfa !== undefined) {
        const price = campaignVotePrice(vote_price_fcfa, locked.vote_price_fcfa);
        if (price !== locked.vote_price_fcfa) updates.vote_price_fcfa = price;
      }
      if (commission_rate !== undefined) {
        await changeCommissionLocked(locked,req.user,{commission_rate,reason:commission_reason??reason},transaction);
      }
      if (status !== undefined && status !== locked.status) {
        // Retirer du site ou remettre en ligne passe par le contrôle de campagne, avec motif et avis.
        if (status !== 'closed') throw fail('Utilisez « Désactiver » ou « Réactiver » pour cette campagne.',409);
        if (locked.status === 'paused') throw fail('Réactivez la campagne avant de la clôturer.',409);
        await campaignControl.log(req.user,'CAMPAIGN_CLOSED','campaign',locked.id,'Campagne clôturée',{},transaction);
      }
      await locked.update(updates,{transaction});
      return locked;
    });
    return res.json({ message: 'Événement mis à jour', event });
  } catch (error) {
if(publicationFailure(error)) return res.status(409).json({code:'CONTRACT_REQUIRED',error:publicationMessage});
        if (error.status) return res.status(error.status).json({error:error.message});
    console.error('Erreur admin updateEvent:', error.message);
    return res.status(500).json({ error: error.message });
  }
};

// ==================== GESTION RETRAITS ====================

exports.getWithdrawals = async (req, res) => {
  try {
    if (!validationResult(req).isEmpty()) return res.status(400).json({error:'Filtres invalides.'});
    const { page = 1, limit = 20, status, search, provider_code, decision_only } = req.query;
    const offset = (page - 1) * parseInt(limit);

    const where = {},conditions=[withdrawalScope.excludePlatform()];
    if (status) where.status = status;
    if(decision_only==='true'){
      delete where.status;
      conditions.push({[Op.or]:[
        {status:'pending',processing_mode:{[Op.or]:[null,'manual']}},
        {status:'processing',technical_block_code:{[Op.ne]:null}}
      ]});
    }
    if (search?.trim()){
      const pattern='%'+search.trim().replace(/[\\%_]/g,'\\$&')+'%';
      where[Op.or]=['destination_name','destination_phone','transaction_ref','$organizer.full_name$','$organizer.email$'].map(field=>
        ({[field]:{[Op.iLike]:pattern}}));
      const term=sequelize.escape(pattern);
      where[Op.or].push(sequelize.literal(`EXISTS (SELECT 1 FROM kpay_operations op
        WHERE op.kind='PAYOUT' AND op.domain_id="Withdrawal".id
        AND (op.provider_reference ILIKE ${term} OR op.external_id ILIKE ${term}))`));
    }
    if(provider_code) conditions.push(sequelize.literal(`EXISTS (SELECT 1 FROM kpay_operations op
      WHERE op.kind='PAYOUT' AND op.domain_id="Withdrawal".id
      AND coalesce(op.pricing_snapshot#>>'{provider_selection,provider_code}','kpay')=${sequelize.escape(provider_code)})`));
    if(conditions.length)where[Op.and]=conditions;

    const withdrawals = await Withdrawal.findAndCountAll({
      where,
      include: [
        {
          model: User,
          as: 'organizer',     // ✅ alias correct
          attributes: ['id', 'full_name', 'email', 'phone']
        },
        {
          model: Event,
          as: 'event',         // ✅ alias correct
          attributes: ['id', 'title'],
          required: false
        }
      ],
      order: [['requested_at', 'DESC'], ['id', 'DESC']],
      limit: parseInt(limit),
      offset
    });

    const withdrawalIds = withdrawals.rows.map(row => row.id);
    const [stats, operations, providers, manualSettlements, withdrawalAudit] = await Promise.all([Withdrawal.findAll({
      attributes: [
        'status',
        [sequelize.literal("COUNT(*) FILTER (WHERE (status='pending' AND processing_mode IS DISTINCT FROM 'automatic') OR (status='processing' AND technical_block_code IS NOT NULL))"),'decision_count'],
        [sequelize.fn('COUNT', sequelize.col('Withdrawal.id')), 'count'],
        [sequelize.fn('SUM',   sequelize.col('amount_fcfa')),   'total']
      ],
      where: withdrawalScope.excludePlatform(),
      group: ['status'],
      raw: true
    }), withdrawalIds.length ? KpayOperation.findAll({
      where: { kind: 'PAYOUT', domain_id: { [Op.in]: withdrawalIds } },
      attributes: ['domain_id', 'status', 'provider_reference', 'started_at', 'error_code', 'pricing_snapshot'],
      raw: true
    }) : [], sequelize.query('SELECT code FROM payment_providers ORDER BY code',{type:sequelize.QueryTypes.SELECT}), withdrawalIds.length ? sequelize.query(
      'SELECT * FROM withdrawal_manual_settlements WHERE withdrawal_id = ANY($1::uuid[]) ORDER BY created_at DESC',
      {bind:[withdrawalIds],type:sequelize.QueryTypes.SELECT,logging:false}) : [], withdrawalIds.length ? sequelize.query(
      'SELECT a.*,u.full_name AS actor_name FROM withdrawal_admin_audit a JOIN users u ON u.id=a.actor_id WHERE a.withdrawal_id=ANY($1::uuid[]) ORDER BY a.created_at',
      {bind:[withdrawalIds],type:sequelize.QueryTypes.SELECT,logging:false}) : []]);
    const partnerRows=withdrawalIds.length?await sequelize.query(`SELECT w.id,to_jsonb(w)->>'partner_id' AS partner_id,
      to_jsonb(w)->>'public_id' AS public_id,p.referral_code,u.full_name AS partner_name FROM withdrawals w
      LEFT JOIN partners p ON p.id=to_jsonb(w)->>'partner_id' LEFT JOIN users u ON u.id=p.user_id
      WHERE w.id=ANY($1::uuid[]) AND to_jsonb(w)->>'partner_id' IS NOT NULL`,
      {bind:[withdrawalIds],type:sequelize.QueryTypes.SELECT,logging:false}):[];
    const [decisions,routing]=await Promise.all([review.decisions(withdrawalIds,true),review.routing(withdrawalIds)]);
    const operationsByWithdrawal = new Map(operations.map(operation => [operation.domain_id, operation]));
    const manualByWithdrawal=new Map();for(const item of manualSettlements)if(!manualByWithdrawal.has(item.withdrawal_id))manualByWithdrawal.set(item.withdrawal_id,item);
    const auditByWithdrawal=new Map();for(const item of withdrawalAudit)auditByWithdrawal.set(item.withdrawal_id,[...(auditByWithdrawal.get(item.withdrawal_id)||[]),item]);
    const partnerByWithdrawal=new Map(partnerRows.map(item=>[item.id,item]));

    res.json({
      total:       withdrawals.count,
      page:        parseInt(page),
      totalPages:  Math.ceil(withdrawals.count / parseInt(limit)),
      providers,
      withdrawals: withdrawals.rows.map(row => {
        const operation = operationsByWithdrawal.get(row.id);
        const partner=partnerByWithdrawal.get(row.id);
        return { ...row.toJSON(), review_decision:decisions.get(row.id)||null,review_routing:routing.get(row.id)||null,
          withdrawal_type:partner?'partner':'organizer',partner_public_id:partner?.public_id||null,partner_name:partner?.partner_name||null,
          provider_code: operation ? operation.pricing_snapshot?.provider_selection?.provider_code ?? 'kpay' : null,
          provider_status: operation?.status ?? null, provider_reference: operation?.provider_reference ?? null,
          provider_started_at:operation?.started_at??null,provider_error_code:operation?.error_code??null,
          manual_settlement:manualByWithdrawal.get(row.id)||null,admin_audit:auditByWithdrawal.get(row.id)||[] };
      }),
      stats: stats.reduce((acc, s) => {
        acc[s.status] = {
          count: parseInt(s.count),
          decision_count:parseInt(s.decision_count),
          total: parseInt(s.total || 0)
        };
        return acc;
      }, {})
    });

  } catch (error) {
    console.error('Erreur getWithdrawals:', error.message);
    res.status(500).json({ error: error.message });
  }
};


exports.processWithdrawal = async (req,res)=>{
  try{
    const errors=validationResult(req);
    if(!errors.isEmpty())return res.status(400).json({errors:errors.array()});
    const {action,rejection_reason}=req.body;
    res.json(await require('../services/withdrawalProcessing').processWithdrawal(req.params.withdrawalId,action,req.user,rejection_reason));
  }catch(error){
    res.status(error.status||503).json({error:error.status?error.message:'Traitement indisponible. Actualisez avant toute nouvelle action.',
      ...(typeof error.code==='string'&&/^[A-Z0-9_]{1,64}$/.test(error.code)?{code:error.code}:{})});
  }
};

// ==================== STATISTIQUES GLOBALES ====================

exports.getPlatformStats = async (req, res) => {
  try {
    const { period = 'month' } = req.query;

    const now = new Date();
    let startDate;

    switch (period) {
      case 'week':  startDate = new Date(now.setDate(now.getDate() - 7));         break;
      case 'year':  startDate = new Date(now.setFullYear(now.getFullYear() - 1)); break;
      default:      startDate = new Date(now.setMonth(now.getMonth() - 1));
    }

    const [newUsers, newEvents, payments] = await Promise.all([
      User.count({  where: { created_at: { [Op.gte]: startDate } } }),
      Event.count({ where: { created_at: { [Op.gte]: startDate } } }),
      Payment.findOne({
        where: { status: 'success', created_at: { [Op.gte]: startDate } },
        attributes: [
          [sequelize.fn('SUM', sequelize.col('amount_fcfa')),       'total'],
          [sequelize.fn('SUM', sequelize.col('commission_amount')), 'commission']
        ],
        raw: true
      })
    ]);

    // Top organisateurs — ✅ COUNT corrigé + alias correct
    const topOrganizers = await Event.findAll({
      attributes: [
        'organizer_id',
        [sequelize.fn('COUNT', sequelize.col('Event.id')),          'event_count'], // ✅
        [sequelize.fn('SUM',   sequelize.col('total_collected')),   'total_revenue']
      ],
      include: [{
        model: User,
        as: 'organizer',       // ✅ alias correct
        attributes: ['id', 'full_name', 'email']
      }],
      group: ['Event.organizer_id', 'organizer.id'],
      order: [[sequelize.fn('SUM', sequelize.col('total_collected')), 'DESC']],
      limit: 5
    });

    res.json({
      period,
      start_date: startDate,
      end_date:   new Date(),
      metrics: {
        new_users:  newUsers,
        new_events: newEvents,
        revenue: {
          total:      Number(payments?.total      || 0),
          commission: Number(payments?.commission || 0)
        }
      },
      top_organizers: topOrganizers
    });

  } catch (error) {
    console.error('Erreur getPlatformStats:', error.message);
    res.status(500).json({ error: error.message });
  }
};
