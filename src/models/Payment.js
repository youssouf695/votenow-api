const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const Payment = sequelize.define('Payment', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  event_id: {
    type: DataTypes.UUID,
    allowNull: false,
    references: {
      model: 'events',
      key: 'id'
    }
  },
  candidate_id: {
    type: DataTypes.UUID,
    allowNull: false,
    references: {
      model: 'candidates',
      key: 'id'
    }
  },
  wallet_user_id: {type:DataTypes.UUID,allowNull:true,references:{model:'users',key:'id'}},
  voter_phone: {
    type: DataTypes.STRING(20),
    allowNull: true
  },
  voter_name: {
    type: DataTypes.STRING(150)
  },
  amount_fcfa: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  votes_count: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  commission_amount: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  net_to_organizer: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  commission_rate_applied: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
  commercial_supplement_amount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  commercial_supplement_rate_applied: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
  commercial_pricing_snapshot: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
  method: {
    type: DataTypes.ENUM('mtn_momo', 'orange_money', 'card', 'votenow_card'),
    allowNull: true
  },
  provider_ref: {
    type: DataTypes.STRING(100),
    unique: true
  },
  status: {
    type: DataTypes.ENUM('pending', 'success', 'failed', 'refunded'),
    defaultValue: 'pending'
  },
  ip_address: {
    type: DataTypes.INET
  }
}, {
  tableName: 'payments',
  indexes: [
    {
      fields: ['event_id']
    },
    {
      fields: ['candidate_id']
    },
    {
      fields: ['status']
    },
    {
      fields: ['provider_ref']
    }
  ]
});

Payment.configureCommercialSchema = ready => {
  if (ready) return;
  for (const attribute of [
    'commercial_supplement_amount',
    'commercial_supplement_rate_applied',
    'commercial_pricing_snapshot'
  ]) Payment.removeAttribute(attribute);
};

module.exports = Payment;
