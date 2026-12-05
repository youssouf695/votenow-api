const {Event, Candidate} = require('../models');
const {amounts} = require('./kpayAmounts');

const failure = (message,status=400,code) => Object.assign(new Error(message),{status,code});

function voteInteger(value,label) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number<1) throw failure(`${label} invalide`);
  return number;
}

const MAX_MOBILE_VOTES=10000;
const MAX_MOBILE_AMOUNT=1000000;

function budgetVotes(unit,budget,maxVotes) {
  const amount=voteInteger(budget,'Montant');
  if(amount>MAX_MOBILE_AMOUNT) throw failure('Montant supérieur au plafond du paiement.');
  const count=Math.floor(amount/unit);
  if(count<1||count>maxVotes) throw failure('Le montant doit correspondre au minimum à un vote et rester sous le plafond.');
  return count;
}

async function votePrice({event_id,candidate_id,votes_count,nominal_budget_fcfa},transaction,maxVotes=100) {
  const options=transaction?{transaction,lock:transaction.LOCK.UPDATE}:{};
  const event=await Event.findByPk(event_id,options);
  const now=Date.now();
  if (!event || event.archived_at || event.status !== 'active' ||
      (event.starts_at && new Date(event.starts_at).getTime() > now) ||
      (event.ends_at && new Date(event.ends_at).getTime() <= now)) {
    throw failure('Événement non disponible',409);
  }
  const candidate=await Candidate.findOne({where:{id:candidate_id,event_id,is_active:true},...options});
  if (!candidate) throw failure('Candidat non disponible',409);
  const supplementSchema=require('./commercialSupplementSchema');
  const supplementState=await supplementSchema.inspect(transaction);
  const supplementStatus=supplementSchema.state(supplementState.columnCount,supplementState.ready);
  if(supplementStatus==='incomplete')throw supplementSchema.unavailable();
  const supplementSchemaReady=supplementStatus==='ready';
  const [commercial]=supplementSchemaReady?await require('../config/database').query(`SELECT commercial_supplement_rate,commercial_supplement_card_enabled FROM events WHERE id=$1`,
    {bind:[event_id],transaction,type:require('../config/database').QueryTypes.SELECT,logging:false}):[null];
  Object.defineProperties(event,{
    commercial_supplement_rate:{value:commercial?.commercial_supplement_rate??0,enumerable:false},
    commercial_supplement_card_enabled:{value:commercial?.commercial_supplement_card_enabled===true,enumerable:false},
    commercial_supplement_schema_ready:{value:supplementSchemaReady,enumerable:false}
  });
  const count=nominal_budget_fcfa===undefined ? voteInteger(votes_count,'Nombre de votes')
    : budgetVotes(event.vote_price_fcfa,nominal_budget_fcfa,maxVotes);
  return {unitPrice:event.vote_price_fcfa,price:amounts(event.vote_price_fcfa,count,event.commission_rate,maxVotes),event};
}

function quoteBreakdown(unitPrice,price,method,tariff,commercial={rate_bps:0,apply_card:false}) {
  const card=method==='votenow_card';
  const supplementRate=card&&!commercial.apply_card?0:Number(commercial.rate_bps||0);
  const supplement=Number((BigInt(price.gross)*BigInt(supplementRate)+5000n)/10000n);
  if (!card) {
    const value=tariff?.rate_bps ?? process.env.VOTENOW_KPAY_VOTE_FEE_BPS ?? '500';
    const rate=Number(value);
    if (!/^\d{1,5}$/.test(value)||rate>10000) throw failure('Tarif de paiement VoteNow indisponible.',503);
    // Apply the rate once to the nominal total, rounding half a franc up.
    const fee=Number((BigInt(price.gross)*BigInt(rate)+5000n)/10000n);
    const requested=price.gross+fee+supplement;
    if (!Number.isSafeInteger(requested)||requested>MAX_MOBILE_AMOUNT) throw failure('Montant demandé supérieur au plafond du paiement mobile.',400);
    return {
      method,currency:'XAF',unit_price_fcfa:unitPrice,votes_count:price.count,nominal_fcfa:price.gross,
      votenow_payment_fee_fcfa:fee,commercial_supplement_fcfa:supplement,requested_amount_fcfa:requested,
      ...(tariff ? {votenow_fee_version_id:tariff.id} : {}),
      collection_fee_fcfa:null,total_debit_fcfa:null,confirmable:false
    };
  }
  const debit=price.gross+supplement;
  if(!Number.isSafeInteger(debit)||debit>2147483647)throw failure('Montant Card supérieur au plafond autorisé.',400);
  return {
    method,currency:'XAF',unit_price_fcfa:unitPrice,votes_count:price.count,nominal_fcfa:price.gross,
    commercial_supplement_fcfa:supplement,collection_fee_fcfa:0,total_debit_fcfa:debit,confirmable:true
  };
}

function commercialPolicy(event,method='mobile_money') {
  if(event.commercial_supplement_schema_ready===false)return {rate_bps:0,apply_card:false};
  const rate=Number(event.commercial_supplement_rate||0);
  if(!Number.isFinite(rate)||rate<0||rate>999.99)throw failure('Configuration tarifaire indisponible.',503);
  return {rate_bps:Math.round(rate*100),apply_card:method!=='votenow_card'||event.commercial_supplement_card_enabled===true};
}

function publicVoteQuote(quote) {
  const common={method:quote.method,currency:quote.currency,unit_price_fcfa:quote.unit_price_fcfa,
    votes_count:quote.votes_count,nominal_fcfa:quote.nominal_fcfa,confirmable:quote.confirmable};
  if(quote.method==='votenow_card')return {...common,fees_fcfa:quote.total_debit_fcfa-quote.nominal_fcfa,total_debit_fcfa:quote.total_debit_fcfa};
  return {...common,fees_fcfa:quote.requested_amount_fcfa-quote.nominal_fcfa,
    requested_amount_fcfa:quote.requested_amount_fcfa,total_debit_fcfa:null};
}

function unavailableKpayTotal() {
  return failure('Le paiement mobile est indisponible.',503,'PAYMENT_UNAVAILABLE');
}

function kpayVoteMode() {
  const local = ['development','test'].includes(process.env.NODE_ENV);
  if ((process.env.NODE_ENV === 'production' || (local && process.env.KPAY_LOCAL_LIVE_VOTES_ENABLED === 'true')) &&
      (process.env.KPAY_MODE || '').trim() === 'production' &&
      (process.env.PAYMENT_PROVIDER_MANAGER_ENABLED==='true'||require('../config/kpay').getConfig().mode === 'production')) return 'live';
  if (local &&
    process.env.KPAY_SANDBOX_VOTES_ENABLED === 'true' &&
    (process.env.PAYMENT_PROVIDER_MANAGER_ENABLED==='true'?process.env.KPAY_MODE==='sandbox':require('../config/kpay').getConfig().mode === 'sandbox')) return 'sandbox';
  return null;
}

module.exports={votePrice,voteInteger,quoteBreakdown,commercialPolicy,publicVoteQuote,unavailableKpayTotal,kpayVoteMode,budgetVotes,MAX_MOBILE_VOTES,MAX_MOBILE_AMOUNT};
