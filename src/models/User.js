const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');
const bcrypt = require('bcryptjs');

const User = sequelize.define('User', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  auth_version:{type:DataTypes.INTEGER,allowNull:false,defaultValue:0},
  email: {
    type: DataTypes.STRING(255),
    unique: true,
    allowNull: false,
    validate: { isEmail: true }
  },
  phone: {
    type: DataTypes.STRING(20),
    unique: true
  },
  full_name: {
    type: DataTypes.STRING(150),
    allowNull: false
  },
  role: {
    type: DataTypes.ENUM('admin', 'organizer', 'voter'),
    defaultValue: 'voter'
  },
  password_hash: {
    type: DataTypes.TEXT
  },
  avatar_url: {
    type: DataTypes.TEXT
  },
  is_verified: {
    type: DataTypes.BOOLEAN,
    defaultValue: false
  },
  balance_fcfa: {
    type: DataTypes.INTEGER,
    defaultValue: 0
  },
  commission_rate_override: { type: DataTypes.DECIMAL(5, 2), allowNull: true, validate: { min: 0, max: 50 } }
}, {
  tableName: 'users',
});

User.prototype.validatePassword = async function(password) {
  return bcrypt.compare(password, this.password_hash);
};

module.exports = User;
