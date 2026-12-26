const {publicationFailure,publicationMessage}=require('../services/organizerContracts');
const { Event, Candidate, User, CampaignCategory } = require('../models');
const sequelize = require('../config/database'); // ✅ import direct
const { validationResult } = require('express-validator');
const { Op } = require('sequelize');
const { campaignVotePrice } = require('../services/campaignVotePrice');
const commissionService = require('../services/campaignCommission');
const publicResults = require('../services/publicResults');
const { avatar: candidateAvatar } = require('../services/campaignSettings');


// ==================== UTILITAIRE ====================
const generateSlug = (title) => {
  return title
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // retire accents
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/--+/g, '-')
    .trim();
};


// ==================== CRÉER UN ÉVÉNEMENT ====================
exports.createEvent = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      title, description, vote_price_fcfa,
      votes_per_payment, starts_at, ends_at,
      allow_anonymous, show_results, max_candidates
    } = req.body;

    const price = campaignVotePrice(vote_price_fcfa);

    // Slug unique
    let slug  = generateSlug(title);
    let count = 1;
    while (await Event.findOne({ where: { slug } })) {
      slug = `${generateSlug(title)}-${count++}`;
    }

    const inheritedCommission = await commissionService.resolve(req.user.id);
    const event = await sequelize.transaction(async transaction=>{
      await User.findByPk(req.user.id,{transaction,lock:transaction.LOCK.UPDATE});
      const hasPreviousCampaign=await Event.count({where:{organizer_id:req.user.id},transaction});
      const created=await Event.create({
      organizer_id:    req.user.id,
      title,
      slug,
      description:     description     || null,
      cover_image_url: req.body.cover_image_url || null,
      avatar_url: req.body.avatar_url || null,
      site_config: req.body.site_config ? require('../services/campaignSettings').settings(req.body.site_config) : null,
      vote_price_fcfa: price,
      votes_per_payment: votes_per_payment || 1,
      commission_rate: inheritedCommission.commission_rate,
      commission_rate_override: null,
      max_candidates:  max_candidates  || null,
      allow_anonymous: allow_anonymous !== undefined ? allow_anonymous : true,
      show_results:    show_results    !== undefined ? show_results    : true,
      starts_at:       starts_at       || null,
      ends_at:         ends_at         || null,
      status:          'draft'
      },{transaction});
      await require('../services/organizerContracts').createForCampaign(created.id,transaction);
      if(hasPreviousCampaign===0)await require('../services/adminUserOutreach').recordFirstCampaign(req.user.id,created.id,transaction);
      return created;
    });

    res.status(201).json({ message: 'Événement créé avec succès', event });

  } catch (error) {
    console.error('Erreur createEvent:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};

// ==================== GET EVENT BY ID (PROTÉGÉ) ====================
exports.getEventById = async (req, res) => {
  try {
    const { id } = req.params;
    const event = await Event.findOne({
      where: { id, organizer_id: req.user.id },
      include: [{ model: CampaignCategory, as: 'categories' }, {
        model: Candidate,
        as: 'candidates', // ← AJOUTE L'ALIAS ICI !
        where: { is_active: true },
        required: false
      }]
    });

    if (!event) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    const control = require('../services/campaignControl');
    event.setDataValue('control', (await control.forEvents([event.id])).get(event.id) || null);
    event.setDataValue('can_delete', (await control.deletable([event.id])).has(event.id));
    res.json({ event });
  } catch (error) {
    console.error('Erreur getEventById:', error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};

// ==================== GET EVENT BY ID (PUBLIC) ====================
exports.getPublicEventById = async (req, res) => {
  try {
    const { id } = req.params;

    const event = await Event.findOne({
      where: { 
        id,
        status: { [Op.in]: ['active', 'closed'] }, archived_at: null
      },
      include: [{ model: CampaignCategory, as: 'categories' }, {
        model: Candidate,
        as: 'candidates', // ← AJOUTE L'ALIAS ICI
        where: { is_active: true },
        required: false
      }]
    });

    if (!event) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    if (event.candidates) {
      event.candidates.sort((a, b) => b.vote_count - a.vote_count);
    }

    res.json({ event: publicResults.publicEvent(event) });
  } catch (error) {
    console.error('Erreur getPublicEventById:', error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};

// ==================== MES ÉVÉNEMENTS ====================
exports.getMyEvents = async (req, res) => {
  try {
    const { status, page = 1, limit = 20 } = req.query;
    const offset = (page - 1) * parseInt(limit);

    const control = require('../services/campaignControl');
    const where = { organizer_id: req.user.id, [Op.and]: [sequelize.literal(control.VISIBLE('"Event"'))] };
    if (status) where.status = status;

    const events = await Event.findAndCountAll({
      where,
      distinct: true,
      include: [{ model: CampaignCategory, as: 'categories' }, {
        model: Candidate,
        as: 'candidates',      // ✅ alias correct
        attributes: ['id', 'name', 'number', 'vote_count', 'photo_url'],
        required: false
      }],
      order: [['created_at', 'DESC']],
      limit: parseInt(limit),
      offset
    });

    if(events.rows.length){const [progress]=await sequelize.query('SELECT event_id,step,completed,revision,published_at,data FROM campaign_setups WHERE event_id IN (:ids)',{replacements:{ids:events.rows.map(e=>e.id)}});for(const e of events.rows){const p=progress.find(p=>p.event_id===e.id);if(p&&!p.published_at&&e.status==='draft'){e.setDataValue('setup_progress',{step:p.step,completed:p.completed,revision:p.revision});e.setDataValue('title',p.data.basics.title.trim()||e.title);e.setDataValue('cover_image_url',p.data.basics.cover_image_url||null);e.setDataValue('avatar_url',p.data.basics.avatar_url||null);}}
      const [waiting]=await sequelize.query("SELECT event_id,count(*)::integer AS total FROM campaign_applications WHERE status='pending' AND event_id IN (:ids) GROUP BY event_id",{replacements:{ids:events.rows.map(e=>e.id)}});
      for(const e of events.rows)e.setDataValue('pending_applications',waiting.find(w=>w.event_id===e.id)?.total||0);
    }
    const ids = events.rows.map(row => row.id);
    const [controls, deletable] = await Promise.all([control.forEvents(ids), control.deletable(ids)]);
    for (const row of events.rows) {
      row.setDataValue('control', controls.get(row.id) || null);
      row.setDataValue('can_delete', deletable.has(row.id));
    }
    res.json({
      events: events.rows,
      total: events.count,
      page: parseInt(page),
      totalPages: Math.ceil(events.count / parseInt(limit))
    });

  } catch (error) {
    console.error('Erreur getMyEvents:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};


// ==================== DÉTAIL PAR SLUG (PROTÉGÉ) ====================
exports.getEventBySlug = async (req, res) => {
  try {
    const { slug } = req.params;

    const event = await Event.findOne({
      where: { slug, archived_at: null },
      include: [
        {
          model: Candidate,
          as: 'candidates',    // ✅ alias correct
          where: { is_active: true },
          required: false
          // ⚠️ order dans un include n'est pas supporté — trié ci-dessous
        },
        {
          model: User,
          as: 'organizer',
          attributes: ['id', 'full_name']
        }
      ],
      // ✅ order sur la query principale pour les candidats
      order: [[{ model: Candidate, as: 'candidates' }, 'vote_count', 'DESC']]
    });

    if (!event) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    if (event.status === 'draft' && event.organizer_id !== req.user?.id) {
      return res.status(403).json({ error: 'Événement non publié' });
    }

    res.json({ event });

  } catch (error) {
    console.error('Erreur getEventBySlug:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};

// ==================== DÉTAIL PAR SLUG (PUBLIC) ====================
exports.getPublicEventBySlug = async (req, res) => {
  try {
    const { slug } = req.params;
    console.log('🔍 [PUBLIC] Slug reçu:', slug);
    console.log('🔍 [PUBLIC] Utilisateur:', req.user ? 'Connecté' : 'Non connecté'); // ← Vérifie si req.user existe

    const event = await Event.findOne({
      where: { slug, archived_at: null },
      include: [{ model: CampaignCategory, as: 'categories' }, {
        model: Candidate,
        as: 'candidates',
        where: { is_active: true },
        required: false
      }]
    });

    if (!event || event.status === 'paused') {
      const removed = await require('../services/campaignControl').unavailable(slug);
      return res.status(404).json({ error: removed ? 'Campagne indisponible' : 'Événement non trouvé', ...(removed ? { code: 'CAMPAIGN_UNAVAILABLE' } : {}) });
    }

    // Ne montrer que les événements publiés
    if (!['active', 'closed'].includes(event.status) || event.archived_at) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    res.json({ event: publicResults.publicEvent(event) });
  } catch (error) {
    console.error('❌ [PUBLIC] Erreur:', error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};

// ==================== MODIFIER UN ÉVÉNEMENT ====================
exports.updateEvent = async (req, res) => {
  try {
    const { id } = req.params;

    const event = await Event.findOne({
      where: { id, organizer_id: req.user.id }
    });

    if (!event) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    if (event.status === 'closed' || event.archived_at) {
      return res.status(400).json({ error: 'Impossible de modifier un événement clôturé' });
    }

    // Champs autorisés à la modification
    const allowed = [
      'title', 'description', 'cover_image_url', 'avatar_url',
      'vote_price_fcfa', 'votes_per_payment',
      'starts_at', 'ends_at', 'max_candidates',
      'allow_anonymous', 'show_results'
    ];

    const updates = {};
    allowed.forEach(field => {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    });

    if (updates.vote_price_fcfa !== undefined) {
      const price = campaignVotePrice(updates.vote_price_fcfa, event.vote_price_fcfa);
      if (price === event.vote_price_fcfa) delete updates.vote_price_fcfa;
      else updates.vote_price_fcfa = price;
    }
    await sequelize.transaction(async transaction => {
      await event.reload({ transaction, lock: transaction.LOCK.UPDATE });
      await require('../services/campaignControl').assertSchedule(event, updates, transaction);
      await event.update(updates, { transaction });
    });

    res.json({ message: 'Événement mis à jour', event });

  } catch (error) {
    console.error('Erreur updateEvent:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};


// ==================== PUBLIER UN ÉVÉNEMENT ====================
exports.publishEvent = async (req, res) => {
  try {
    const { id } = req.params;

    const event = await Event.findOne({
      where: { id, organizer_id: req.user.id }
    });

    if (!event) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    if (event.status !== 'draft') {
      return res.status(400).json({ error: `Impossible de publier un événement "${event.status}"` });
    }

    const [setupRows]=await sequelize.query('SELECT event_id FROM campaign_setups WHERE event_id=:id',{replacements:{id:event.id}});
    if(setupRows.length)return res.status(409).json({error:'Terminez les cinq étapes de création pour publier cette campagne.'});
    const groups=await CampaignCategory.findAll({where:{event_id:event.id}});
    for(const group of groups){if(await Candidate.count({where:{event_id:event.id,category_id:group.id,is_active:true}})<2)return res.status(400).json({error:`Ajoutez au moins deux candidats actifs dans « ${group.name} ».`});}
    const candidateCount = await Candidate.count({ where: { event_id: event.id,is_active:true } });
    if (candidateCount < 2) {
      return res.status(400).json({ error: 'Ajoutez au moins 2 candidats avant de publier' });
    }

    await event.update({
      status:    'active',
      starts_at: event.starts_at || new Date()
    });

    res.json({ message: 'Événement publié avec succès', event });

  } catch (error) {
if(publicationFailure(error)) return res.status(409).json({code:'CONTRACT_REQUIRED',error:publicationMessage});
        console.error('Erreur publishEvent:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};


// ==================== CLÔTURER UN ÉVÉNEMENT ====================
exports.closeEvent = async (req, res) => {
  try {
    const { id } = req.params;

    const event = await Event.findOne({
      where: { id, organizer_id: req.user.id }
    });

    if (!event) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    if (event.status === 'closed' || event.archived_at) {
      return res.status(400).json({ error: 'Événement déjà clôturé' });
    }

    await event.update({ status: 'closed', ends_at: new Date() });

    res.json({ message: 'Événement clôturé', event });

  } catch (error) {
    if(publicationFailure(error)) return res.status(409).json({code:'CONTRACT_REQUIRED',error:publicationMessage});
    console.error('Erreur closeEvent:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};


// ==================== GESTION DES CANDIDATS ====================
exports.getCandidates = async (req, res) => {
  try {
    const { eventId } = req.params;
    const candidates = await Candidate.findAll({
      where: { event_id: eventId },
      order: [['vote_count', 'DESC']]
    });
    res.json({ candidates });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};

exports.addCandidate = async (req, res) => {
  try {
    const { eventId } = req.params;
    const { name, number, bio, photo_url, slogan, category_id, avatar } = req.body;

    const event = await Event.findOne({
      where: { id: eventId, organizer_id: req.user.id }
    });

    if (!event) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    if (event.status === 'closed' || event.archived_at) {
      return res.status(400).json({ error: 'Impossible d\'ajouter un candidat à un événement clôturé' });
    }

    // Vérifier la limite de candidats
    if (event.max_candidates) {
      const currentCount = await Candidate.count({ where: { event_id: eventId } });
      if (currentCount >= event.max_candidates) {
        return res.status(400).json({ error: 'Nombre maximum de candidats atteint' });
      }
    }

    // Numéro unique dans cet événement
    if (number) {
      const existing = await Candidate.findOne({ where: { event_id: eventId, number } });
      if (existing) {
        return res.status(400).json({ error: 'Ce numéro est déjà utilisé' });
      }
    }

    if (slogan !== undefined && (typeof slogan !== 'string' || slogan.length > 200)) return res.status(400).json({ error: 'Slogan limité à 200 caractères' });
    if (category_id && !/^[a-f0-9-]{36}$/i.test(category_id)) return res.status(400).json({ error: 'Catégorie invalide' });
    if (category_id && !await CampaignCategory.findOne({ where: { id: category_id, event_id: eventId } })) return res.status(400).json({ error: 'Catégorie invalide pour cette campagne' });
    const candidate = await Candidate.create({
      event_id:  eventId,
      name,
      slogan: slogan?.trim() || null,
      category_id: category_id || null,
      number:    number    || null,
      bio:       bio       || null,
      photo_url: photo_url || null,
      avatar: candidateAvatar(avatar)
    });

    res.status(201).json({ message: 'Candidat ajouté avec succès', candidate });

  } catch (error) {
    console.error('Erreur addCandidate:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};


// ==================== MODIFIER UN CANDIDAT ====================
exports.updateCandidate = async (req, res) => {
  try {
    const { candidateId } = req.params;

    const candidate = await Candidate.findByPk(candidateId, {
      include: [{
        model: Event,
        as: 'event',           // ✅ alias correct
        where: { organizer_id: req.user.id }
      }]
    });

    if (!candidate) {
      return res.status(404).json({ error: 'Candidat non trouvé' });
    }

    const allowed = ['slogan', 'category_id', 'name', 'number', 'bio', 'photo_url', 'avatar', 'is_active', 'position', 'metadata'];
    const updates = {};
    allowed.forEach(field => {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    });

    if (candidate.event?.archived_at) return res.status(409).json({ error: 'Campagne archivée' });
    if (updates.slogan !== undefined && updates.slogan !== null && (typeof updates.slogan !== 'string' || updates.slogan.length > 200)) return res.status(400).json({ error: 'Slogan limité à 200 caractères' });
    if (updates.category_id && !/^[a-f0-9-]{36}$/i.test(updates.category_id)) return res.status(400).json({ error: 'Catégorie invalide' });
    if (updates.category_id && !await CampaignCategory.findOne({ where: { id: updates.category_id, event_id: candidate.event_id } })) return res.status(400).json({ error: 'Catégorie invalide pour cette campagne' });
    if (updates.avatar !== undefined) updates.avatar = candidateAvatar(updates.avatar);
    if (updates.category_id === '') updates.category_id = null;
    await candidate.update(updates);

    res.json({ message: 'Candidat mis à jour', candidate });

  } catch (error) {
    console.error('Erreur updateCandidate:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};


// ==================== SUPPRIMER UN CANDIDAT ====================
exports.deleteCandidate = async (req, res) => {
  try {
    const { candidateId } = req.params;

    const candidate = await Candidate.findByPk(candidateId, {
      include: [{
        model: Event,
        as: 'event',           // ✅ alias correct
        where: { organizer_id: req.user.id }
      }]
    });

    if (!candidate) {
      return res.status(404).json({ error: 'Candidat non trouvé' });
    }

    if (candidate.event?.archived_at) return res.status(409).json({ error: 'Campagne archivée : historique conservé.' });
    if (candidate.vote_count > 0) {
      // Soft delete — ne pas supprimer un candidat qui a déjà reçu des votes
      await candidate.update({ is_active: false });
      return res.json({ message: 'Candidat désactivé (avait des votes)' });
    }

    const [applications]=await sequelize.query('SELECT 1 FROM campaign_applications WHERE candidate_id=:id LIMIT 1',{replacements:{id:candidate.id}});
    if(applications.length)return res.status(409).json({error:'Ce candidat provient d’une candidature approuvée. Désactivez-le pour conserver le dossier.'});
    await candidate.destroy();
    res.json({ message: 'Candidat supprimé avec succès' });

  } catch (error) {
    console.error('Erreur deleteCandidate:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};


// ==================== ROUTES PUBLIQUES ====================

exports.getPublicEvents = async (req, res) => {
  try {
    const { publicStatus, publicPage } = require('../services/publicCampaigns');
    const now = new Date();
    const events = await publicPage(Event, req.query, now);
    res.json({
      events: events.rows.map(row => {
        const { active_before, ...data } = publicResults.publicEvent(row);
        return { ...data, display_status: publicStatus(data, now) };
      }),
      total: events.count, page: events.page, totalPages: events.totalPages,
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Liste des campagnes indisponible' });
  }
};


exports.getEventRanking = async (req, res) => {
  try {
    const { slug } = req.params;

    const event = await Event.findOne({
      where: { slug,status:{[Op.in]:['active','closed']},archived_at:null },
      attributes: ['id', 'title', 'show_results', 'site_config']
    });

    if (!event) {
      return res.status(404).json({ error: 'Événement non trouvé' });
    }

    if (publicResults.resultsHidden(event)) return publicResults.hiddenResponse(res);

    const { ranking, total } = await publicResults.ranking(event.id, { limit: 100 });

    res.json({
      event: { id: event.id, title: event.title },
      ranking,
      total_votes: total
    });

  } catch (error) {
    console.error('Erreur getEventRanking:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Opération de campagne indisponible' });
  }
};
