const test = require('node:test');
const assert = require('node:assert/strict');
const { Sequelize, DataTypes } = require('sequelize');
const { publicPage } = require('../src/services/publicCampaigns');

// Exécute les SELECT générés par Sequelize sans connexion à une base externe.
test('classement public stable et positions conservées dans la liste mixte', {
  skip: !process.getBuiltinModule?.('node:sqlite')
}, async t => {
  const { DatabaseSync } = require('node:sqlite');
  const memory = new DatabaseSync(':memory:');
  t.after(() => memory.close());
  const db = new Sequelize('test', 'test', '', { dialect: 'postgres', logging: false });
  const Event = db.define('Event', {
    status: DataTypes.STRING, title: DataTypes.STRING, total_votes: DataTypes.INTEGER,
    created_at: DataTypes.INTEGER, archived_at: DataTypes.DATE,
    starts_at: DataTypes.DATE, ends_at: DataTypes.DATE
  }, { tableName: 'events', timestamps: false });
  const User = db.define('User', { full_name: DataTypes.STRING }, { tableName: 'users', timestamps: false });
  Event.belongsTo(User, { as: 'organizer', foreignKey: 'organizer_id' });
  memory.exec(`CREATE TABLE users(id INTEGER, full_name TEXT);
    CREATE TABLE events(id INTEGER, status TEXT, total_votes INTEGER, created_at INTEGER,
      starts_at TEXT, ends_at TEXT, archived_at TEXT, title TEXT DEFAULT 'test', organizer_id INTEGER);
    INSERT INTO events(id,status,total_votes,created_at,starts_at,ends_at,archived_at) VALUES
      (1,'active',0,10,NULL,NULL,NULL),(2,'closed',500,9,NULL,NULL,NULL),
      (3,'active',3,8,NULL,NULL,NULL),(4,'active',100,7,'2030-01-01',NULL,NULL),
      (5,'active',8,6,NULL,NULL,NULL),(6,'active',99,5,NULL,'2020-01-01',NULL),
      (8,'active',3,4,NULL,NULL,NULL),(7,'active',3,4,NULL,NULL,NULL),
      (9,'active',NULL,3,NULL,NULL,NULL),(10,'active',200,2,NULL,NULL,'2020-01-01'),
      (11,'draft',300,1,NULL,NULL,NULL);
    UPDATE events SET title='autre' WHERE id IN (1,8);`);
  db.transaction = (options, run) => {
    assert.equal(options.isolationLevel, 'REPEATABLE READ');
    return run();
  };
  db.query = async (sql, options) => {
    const rows = memory.prepare(sql.replaceAll(' ILIKE ', ' LIKE ')).all();
    return options.plain ? rows[0] : rows.map(row => Event.build(row, { raw: true }));
  };
  const now = new Date('2026-01-01');
  async function check(query, expected, limit) {
    const ids = [];
    for (let page = 1; page <= Math.ceil(expected.length / limit); page++) {
      const result = await publicPage(Event, { ...query, page, limit }, now);
      assert.equal(result.count, expected.length);
      assert.equal(result.totalPages, Math.ceil(expected.length / limit));
      ids.push(...result.rows.map(row => row.id));
    }
    assert.deepEqual(ids, expected);
  }
  for (const limit of [1, 2, 3, 9]) {
    await check({}, [5,2,3,4,7,6,8,1,9], limit);
    await check({ status: 'active' }, [5,3,7,8,1,9], limit);
    await check({ status: 'all', search: 'test' }, [2,5,4,3,6,7,9], limit);
  }
  await check({ status: 'closed' }, [2,6], 1);
  await check({ status: 'upcoming' }, [4], 1);
});
