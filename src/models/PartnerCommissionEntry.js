const {DataTypes}=require('sequelize');
const sequelize=require('../config/database');
module.exports=sequelize.define('PartnerCommissionEntry',{
 id:{type:DataTypes.BIGINT,primaryKey:true,autoIncrement:true},partner_id:{type:DataTypes.STRING(26),allowNull:false},
 kind:{type:DataTypes.STRING(16),allowNull:false},payment_id:{type:DataTypes.UUID,allowNull:true},withdrawal_id:{type:DataTypes.UUID,allowNull:true},
 policy_version:{type:DataTypes.INTEGER,allowNull:true},commission_base_fcfa:{type:DataTypes.INTEGER,allowNull:true},share_bps:{type:DataTypes.INTEGER,allowNull:true},
 amount_fcfa:{type:DataTypes.BIGINT,allowNull:false},operation_id:{type:DataTypes.UUID,allowNull:true},provider_code:{type:DataTypes.STRING,allowNull:true},
 provider_account_id:{type:DataTypes.UUID,allowNull:true},created_at:{type:DataTypes.DATE,allowNull:false,defaultValue:DataTypes.NOW}
},{tableName:'partner_commission_entries',timestamps:false});
