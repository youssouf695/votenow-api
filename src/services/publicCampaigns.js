const { Op } = require('sequelize');
function buildPublicQuery(query, now = new Date()) {
  const status = query.status === undefined ? 'all' : query.status;
  if (!['all', 'active', 'upcoming', 'closed'].includes(status)) throw Object.assign(new Error('Filtre de campagne invalide'), { status: 400 });
  const page = Math.max(1, Math.min(100000, Math.floor(Number(query.page) || 1)));
  const limit = Math.max(1, Math.min(100, Math.floor(Number(query.limit) || 10)));
  const ended = { [Op.or]: [{ status: 'closed' }, { status: 'active', ends_at: { [Op.lte]: now } }] };
  const notEnded = { [Op.or]: [{ ends_at: null }, { ends_at: { [Op.gt]: now } }] };
  let where;
  if (status === 'closed') where = ended;
  else if (status === 'upcoming') where = { status: 'active', starts_at: { [Op.gt]: now }, [Op.and]: [notEnded] };
  else if (status === 'active') where = { status: 'active', [Op.and]: [notEnded, { [Op.or]: [{ starts_at: null }, { starts_at: { [Op.lte]: now } }] }] };
  else where = { status: { [Op.in]: ['active', 'closed'] } };
  where.archived_at = null;
  if (query.search !== undefined) {
    if (typeof query.search !== 'string' || query.search.length > 120) {
      throw Object.assign(new Error('Recherche de campagne invalide'), { status: 400 });
    }
    const term = query.search.trim();
    if (term) {
      const pattern = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
      where[Op.and] = [...(where[Op.and] || []), { title: { [Op.iLike]: pattern } }];
    }
  }
  return { where, page, limit };
}
function publicStatus(event, now = Date.now()) {
  if (event.status === 'closed' || (event.ends_at && new Date(event.ends_at).getTime() <= now)) return 'closed';
  if (event.starts_at && new Date(event.starts_at).getTime() > now) return 'upcoming';
  return event.status;
}
const chronological = [['created_at', 'DESC'], ['id', 'ASC']];
async function publicPage(Event, query, now = new Date()) {
  const { where, page, limit } = buildPublicQuery(query, now);
  const paginate = ({ rows, count }) => ({ rows, count, page, totalPages: Math.ceil(count / limit) });
  const db = Event.sequelize;
  const include = [{ association: 'organizer', attributes: ['id', 'full_name'] }];
  const options = { where, include, order: chronological, limit, offset: (page - 1) * limit };
  // Compteur de la campagne crédité lors de la validation des votes.
  const ranked = [[db.fn('COALESCE', db.col('Event.total_votes'), 0), 'DESC'], ...chronological];
  if (query.status && query.status !== 'all') {
    if (query.status === 'active') options.order = ranked;
    return paginate(await Event.findAndCountAll(options));
  }

  // Dans la vue mixte, conserver chaque emplacement hors classement. La fenêtre
  // compte les campagnes en cours avant la page, y compris en cas de recherche.
  return db.transaction({ isolationLevel: 'REPEATABLE READ' }, async transaction => {
    const instant = db.escape(now);
    const preceding = db.literal(`COUNT(*) FILTER (WHERE "Event"."status" = 'active'
      AND ("Event"."starts_at" IS NULL OR "Event"."starts_at" <= ${instant})
      AND ("Event"."ends_at" IS NULL OR "Event"."ends_at" > ${instant}))
      OVER (ORDER BY "Event"."created_at" DESC, "Event"."id" ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)`);
    const result = await Event.findAndCountAll({
      ...options, transaction,
      attributes: { include: [[preceding, 'active_before']] },
    });
    const active = result.rows.filter(row => publicStatus(row, now) === 'active');
    if (!active.length) return paginate(result);
    const rankedRows = await Event.findAll({
      where: buildPublicQuery({ ...query, status: 'active' }, now).where,
      include, order: ranked, offset: Number(active[0].get('active_before')),
      limit: active.length, transaction,
    });
    let index = 0;
    result.rows = result.rows.map(row => publicStatus(row, now) === 'active' ? rankedRows[index++] : row);
    return paginate(result);
  });
}
module.exports = { buildPublicQuery, publicStatus, publicPage };
