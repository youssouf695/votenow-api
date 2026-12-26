const sponsored = require('./sponsoredPayout');
const crypto = require('node:crypto');
const {KpayOperation, Payment, Withdrawal, Event, Candidate, Vote, User, Commission} = require('../models');
const sequelize = require('../config/database');
const client = require('./kpayClient');
const {getConfig} = require('../config/kpay');
const {integer, normalizePhone, grossForNet} = require('./kpayAmounts');
const {postWithdrawal} = require('./withdrawalJournal');
const {outgoing} = require('./operationKinds');

const {walletCredit,resumableWalletNetCheck}=require('./walletCredit');
const terminal = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'RECONCILIATION']);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

function failure(message, status = 400) {
    return Object.assign(new Error(message), {status});
}

function optionalAmount(value) {
    if (value === null || value === undefined || value === '') return null;
    const amount = Number(value);
    return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function payoutAmount(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value))) return null;
    return optionalAmount(value);
}

async function verifiedPayoutBeneficiary(withdrawal, transaction) {
    const {WithdrawalBeneficiary} = require('../models');
    const beneficiary = await WithdrawalBeneficiary.findOne({
        where: {id: withdrawal.beneficiary_id, user_id: withdrawal.organizer_id, deleted_at: null},
        transaction, ...(transaction ? {lock: transaction.LOCK.UPDATE} : {})
    });
    if (!beneficiary?.verified_at || !withdrawal.beneficiary_verified_at ||
        new Date(beneficiary.verified_at).getTime() !== new Date(withdrawal.beneficiary_verified_at).getTime() ||
        beneficiary.phone !== withdrawal.destination_phone || beneficiary.method !== withdrawal.method ||
        beneficiary.full_name !== withdrawal.destination_name) {
        throw failure('Le bénéficiaire du retrait doit être validé et correspondre aux coordonnées enregistrées.', 409);
    }
    if (await require('./withdrawalScope').isPlatform(withdrawal.id, transaction)) await require('./platformEarnings').assertRecipient(withdrawal, transaction);
    return beneficiary;
}

async function verifiedHistoricalBeneficiary(withdrawal, transaction) {
    const {WithdrawalBeneficiary} = require('../models');
    const phone = normalizePhone(withdrawal.destination_phone);
    const where = {user_id: withdrawal.organizer_id, phone, deleted_at: null};
    if (withdrawal.beneficiary_id) where.id = withdrawal.beneficiary_id;
    const beneficiary = await WithdrawalBeneficiary.findOne({
        where, transaction, ...(transaction ? {lock: transaction.LOCK.UPDATE} : {})
    });
    if (!beneficiary?.verified_at || beneficiary.method !== withdrawal.method ||
        !withdrawal.destination_name?.trim() || beneficiary.full_name.trim() !== withdrawal.destination_name.trim()) {
        throw failure('Validez par email un bénéficiaire aux mêmes coordonnées ou annulez le retrait.', 409);
    }
    return beneficiary;
}

async function payoutQuote(withdrawal) {
    if (withdrawal.fee_policy === sponsored.POLICY) {
        await verifiedPayoutBeneficiary(withdrawal);
        return sponsored.revalidate(withdrawal);
    }
    if (process.env.KPAY_PAYOUT_PRICING_CONFIRMED !== 'true') {
        throw failure('Le tarif et l’arrondi des retraits doivent être confirmés auprès de KPay avant tout envoi. Aucun transfert lancé.', 503);
    }
    if (withdrawal.fee_policy === 'recipient_pays_v2') {
        await verifiedPayoutBeneficiary(withdrawal);
        const quote = await require('./recipientPayout').recipientQuote(withdrawal,{legacy:!withdrawal.pricing_snapshot?.provider_selection});
        if (quote.fee !== withdrawal.fee_fcfa || quote.net !== withdrawal.net_fcfa || quote.rate !== withdrawal.pricing_snapshot?.rate || quote.rounding !== withdrawal.pricing_snapshot?.rounding || quote.environment !== withdrawal.pricing_snapshot?.environment || quote.provider_selection?.tariff_id !== withdrawal.pricing_snapshot?.provider_selection?.tariff_id) {
            throw failure('Le tarif ou l’environnement de transfert a changé. Annulez la demande et confirmez un nouveau récapitulatif.', 409);
        }
        return quote;
    }
    const operator = {mtn_momo: 'MTN', orange_money: 'Orange'}[withdrawal.method];
    if (!operator) throw failure('Ce lot prend en charge les retraits MTN et Orange uniquement.', 422);
    await verifiedHistoricalBeneficiary(withdrawal);
    const catalogue = await client.pricelist();
    const country = catalogue.countries?.find(item => item.code === 'CMR' && item.currency === 'XAF');
    const tariff = country?.operators?.find(item => item.operator === operator);
    const quote = grossForNet(withdrawal.amount_fcfa, tariff?.withdrawalRate, process.env.KPAY_PAYOUT_ROUNDING || 'exact');
    return {...quote, operator, retrieved_at: new Date().toISOString()};
}

// Called by signed webhooks, authenticated status lookups and internal deposit failures.
async function applyEvent(event, internal = false, verifiedLookup = false, providerCode = 'kpay', authorizedRepair = false) {
    const prefix = event.event?.startsWith('payout.') ? 'PAYOUT' : 'DEPOSIT';
    const endings = {completed: 'COMPLETED', failed: 'FAILED', cancelled: 'CANCELLED'};
    const expected = endings[event.event?.split('.')[1]];
    if (!expected || event.status !== expected || !event.externalId || !event.paymentId) throw failure('Notification KPay invalide');
    let recordFailure=false,finishedWithdrawal=null;
    const applied = await sequelize.transaction(async transaction => {
        const operation = await KpayOperation.findOne({
            where: {external_id: event.externalId},
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!operation) throw failure('Opération inconnue', 404);
        recordFailure=operation.kind==='DEPOSIT'&&expected==='FAILED'&&operation.status!=='FAILED';
        if ((operation.pricing_snapshot?.provider_selection?.provider_code || 'kpay') !== providerCode) throw failure('Fournisseur incohérent');
        if (outgoing(operation.kind) !== (prefix==='PAYOUT') || operation.environment !== (providerCode==='kpay'?getConfig().mode:require('./paymentProviders/runtime').environment())) throw failure('Opération incohérente');
        const payout = outgoing(operation.kind);
        if (operation.kind==='WALLET_TOPUP'&&internal&&expected==='COMPLETED') throw failure('Confirmation de recharge invalide');
        if (payout && (internal || typeof event.paymentId !== 'string' || !event.paymentId.trim() ||
            (event.isTest != null && typeof event.isTest !== 'boolean') || (event.currency != null && event.currency !== 'XAF'))) {
            throw failure('Confirmation de retrait invalide');
        }
        if ((payout ? payoutAmount(event.amount) : Number(event.amount)) !== operation.expected_amount || (event.currency && event.currency !== 'XAF')) throw failure('Montant ou devise incohérent');
        if (typeof event.isTest === 'boolean' && event.isTest !== (operation.environment === 'sandbox')) throw failure('Environnement incohérent');
        if (event.phoneNumber && operation.request_payload.phoneNumber && normalizePhone(event.phoneNumber) !== operation.request_payload.phoneNumber) throw failure('Bénéficiaire incohérent');
        if (event.provider && operation.request_payload.provider && event.provider !== operation.request_payload.provider) throw failure('Opérateur incohérent');
        if (!internal && operation.provider_id && operation.provider_id !== event.paymentId) throw failure('Référence incohérente');
        if(!payout){
            const [refund]=await sequelize.query("SELECT 1 FROM financial_claim_refunds WHERE operation_id=$1 AND status<>'failed'",
                {bind:[operation.id],transaction,type:sequelize.QueryTypes.SELECT,logging:false});
            if(refund)return Object.assign(operation,{error_code:'REFUND_RESERVED'});
        }
        const repair=authorizedRepair&&verifiedLookup&&!payout&&expected==='COMPLETED'&&operation.status!=='COMPLETED';
        const pendingFailure = payout && operation.status === 'RECONCILIATION' && operation.error_code === 'PAYOUT_FAILURE_UNVERIFIED';
        const resolvesPendingFailure = pendingFailure && (expected === 'COMPLETED' || (verifiedLookup && expected === operation.last_event?.status));
        if (terminal.has(operation.status) && !repair && !resolvesPendingFailure && !(expected==='COMPLETED'&&resumableWalletNetCheck(operation))) {
            if (payout) {
                if ((pendingFailure && expected !== operation.last_event?.status) ||
                    (operation.status !== expected && operation.status !== 'RECONCILIATION')) {
                    await operation.update({error_code: 'CONFLICTING_FINAL_EVENT'}, {transaction});
                }
                return operation;
            }
            if (operation.status === expected && expected === 'FAILED' && !operation.last_event?.failureReason && typeof event.failureReason === 'string') {
                await operation.update({ last_event: event }, { transaction });
            }
            if (operation.status !== expected && operation.status !== 'RECONCILIATION') {
                await operation.update({
                    status: 'RECONCILIATION',
                    error_code: 'CONFLICTING_FINAL_EVENT',
                    last_event: event
                }, {transaction});
            }
            return operation;
        }
        const details = {last_event: internal ? operation.last_event : event};
        if (!internal) {
            details.provider_id = event.paymentId;
            details.provider_reference = event.reference || operation.provider_reference || null;
        }
        const fee = payout ? payoutAmount(event.feeAmount) : optionalAmount(event.feeAmount);
        const net = payout ? payoutAmount(event.netAmount) : optionalAmount(event.netAmount);
        if (!payout || expected === 'COMPLETED') {
            if (fee !== null) details.provider_fee = fee;
            if (net !== null) details.provider_net = net;
        }
        if (payout && operation.status === 'CREATED') {
            await operation.update({...details, status: 'RECONCILIATION', error_code: 'PAYOUT_EVENT_BEFORE_INIT'}, {transaction});
            return operation;
        }
        if (payout && expected !== 'COMPLETED') {
            if (operation.status === 'AWAITING_DETAILS') {
                await operation.update({status: 'RECONCILIATION', error_code: 'CONFLICTING_FINAL_EVENT'}, {transaction});
                return operation;
            }
            if (!verifiedLookup) {
                // A signed failure is a reconciliation candidate, not yet a refund.
                await operation.update({...details, status: 'RECONCILIATION', error_code: 'PAYOUT_FAILURE_UNVERIFIED'}, {transaction});
                return operation;
            }
        }
        if (operation.kind === 'WALLET_TOPUP') {
            const {WalletTopup,WalletEntry}=require('../models/Wallet');
            const topup=await WalletTopup.findByPk(operation.domain_id,{transaction,lock:transaction.LOCK.UPDATE});
            if(!topup||(topup.status!=='pending'&&!(repair&&topup.status==='failed')))throw failure('Recharge déjà finalisée ou absente',409);
            if(expected==='COMPLETED'){
                const policy=topup.pricing_snapshot?.fee_policy;
                const {POLICY}=require('./walletTopupPricing');
                // Initiation values are estimates. Only the legacy gross-for-net contract uses them.
                const legacy=policy!=='same_as_vote'&&policy!==POLICY;
                const delivered=net??(legacy?optionalAmount(operation.provider_net):null);
                const chargedFee=fee??(legacy?optionalAmount(operation.provider_fee):null);
                if(!legacy){
                    details.provider_fee=fee;
                    details.provider_net=net;
                }
                if(policy===POLICY)await require('./votenowFees').requireTopupAccounting(transaction);
                const creditError=walletCredit(topup,operation,delivered,chargedFee);
                if(creditError){await operation.update({...details,status:creditError==='NET_AMOUNT_MISSING'?'AWAITING_DETAILS':'RECONCILIATION',error_code:creditError},{transaction});return operation;}
                await operation.update({error_code:null},{transaction});
                await WalletEntry.create({wallet_id:topup.wallet_id,amount_delta:topup.amount_fcfa,balance_after:0,source_kind:'topup',source_id:topup.id},{transaction});
                await topup.update({status:'success',completed_at:new Date()},{transaction});
            }else await topup.update({status:'failed',completed_at:new Date()},{transaction});
        } else if (prefix === 'DEPOSIT') {
            const payment = await Payment.findByPk(operation.domain_id, {transaction, lock: transaction.LOCK.UPDATE});
            if (!payment) throw new Error('Paiement local absent');
            if (payment.status !== 'pending' && !(repair&&payment.status==='failed'&&!await Vote.count({where:{payment_id:payment.id},transaction}))) {
                await operation.update({
                    ...details,
                    status: 'RECONCILIATION',
                    error_code: 'LOCAL_FINAL_STATE'
                }, {transaction});
                return operation;
            }
            if (expected === 'COMPLETED') {
                const eventRow = await Event.findByPk(payment.event_id, {transaction, lock: transaction.LOCK.UPDATE});
                if (!eventRow) throw new Error('Événement absent');
                await payment.update({
                    status: 'success',
                    provider_ref: event.reference || operation.provider_reference || event.paymentId
                }, {transaction});
                await Vote.bulkCreate(Array.from({length: payment.votes_count}, () => ({
                    payment_id: payment.id, candidate_id: payment.candidate_id, event_id: payment.event_id,
                    quantity: 1, ip_address: payment.ip_address,
                })), {transaction});
                await Candidate.increment({vote_count: payment.votes_count}, {
                    where: {id: payment.candidate_id},
                    transaction
                });
                await Event.increment({
                    total_votes: payment.votes_count,
                    total_collected: payment.amount_fcfa
                }, {where: {id: payment.event_id}, transaction});
                await User.increment({balance_fcfa: payment.net_to_organizer}, {
                    where: {id: eventRow.organizer_id},
                    transaction
                });
                await Commission.create({
                    payment_id: payment.id,
                    event_id: payment.event_id,
                    organizer_id: eventRow.organizer_id,
                    amount_fcfa: payment.commission_amount,
                    rate_applied: payment.commission_rate_applied,
                    base_amount: payment.amount_fcfa,
                    status: 'pending',
                    metadata: {provider: 'kpay', operation_id: operation.id},
                }, {transaction});
            } else await payment.update({status: 'failed'}, {transaction});
        } else if (operation.kind === 'VOTE_REFUND') {
            const refunds = require('./campaignRefund');
            const transfer = await refunds.sending(operation.domain_id, transaction);
            const blocked = !transfer ? ['RECONCILIATION', 'LOCAL_FINAL_STATE']
                : expected !== 'COMPLETED' ? null
                : net === null ? ['AWAITING_DETAILS', 'NET_AMOUNT_MISSING']
                : net !== operation.target_net ? ['RECONCILIATION', 'NET_AMOUNT_MISMATCH'] : null;
            if (blocked) {
                await operation.update({...details, status: blocked[0], error_code: blocked[1]}, {transaction});
                return operation;
            }
            if (expected === 'COMPLETED') await refunds.settle(transfer, {operation, fee: fee ?? (operation.expected_amount - net || Number(operation.pricing_snapshot?.provider_fee) || 0)}, transaction);
            else await refunds.failed(transfer, transaction);
        } else {
            const withdrawal = await Withdrawal.findByPk(operation.domain_id, {
                transaction,
                lock: transaction.LOCK.UPDATE
            });
            if (!withdrawal || withdrawal.status !== 'processing') {
                await operation.update({
                    ...details,
                    status: 'RECONCILIATION',
                    error_code: 'LOCAL_FINAL_STATE'
                }, {transaction});
                return operation;
            }
            if (expected === 'COMPLETED') {
                const delivered = withdrawal.fee_policy === sponsored.POLICY ? net
                    : net ?? (pendingFailure || event.netAmount != null ? null : payoutAmount(operation.provider_net));
                if (delivered === null) {
                    // Un webhook peut précéder la réponse de l'initiation : on attend ses détails.
                    await operation.update({
                        ...details,
                        status: 'AWAITING_DETAILS',
                        error_code: 'NET_AMOUNT_MISSING'
                    }, {transaction});
                    return operation;
                }
                if (delivered !== operation.target_net) {
                    await operation.update({
                        ...details,
                        status: 'RECONCILIATION',
                        error_code: 'NET_AMOUNT_MISMATCH'
                    }, {transaction});
                    return operation;
                }
                if (withdrawal.fee_policy === sponsored.POLICY) {
                    const frozen = withdrawal.pricing_snapshot;
                    const actualFee = fee ?? (providerCode==='kpay'&&event.feeAmount == null ? operation.expected_amount - delivered : null);
                    if (!sponsored.matches(withdrawal, operation.pricing_snapshot) ||
                        operation.target_net !== withdrawal.amount_fcfa || operation.expected_amount !== frozen.gross ||
                        (frozen.net_contract!=='merchant_pays_fee_v1'&&actualFee !== frozen.provider_fee)) {
                        await operation.update({...details, status:'RECONCILIATION', error_code:'PAYOUT_SPONSORED_TERMS_MISMATCH'}, {transaction});
                        return operation;
                    }
                }
                await postWithdrawal(withdrawal, 'settle', 'provider_success', transaction, operation.id);
                finishedWithdrawal = withdrawal.id;
                await withdrawal.update({
                    status: 'done',
                    completed_at: new Date(),
                    transaction_ref: event.reference || operation.provider_reference || event.paymentId
                }, {transaction});
            } else {
                // Le montant réservé est restitué une seule fois après échec confirmé.
                await postWithdrawal(withdrawal, 'release', 'provider_failure', transaction, operation.id);
                finishedWithdrawal = withdrawal.id;
                await withdrawal.update({
                    status: 'rejected',
                    completed_at: new Date(),
                    rejection_reason: 'Transfert non effectué. Montant restitué au solde.'
                }, {transaction});
            }
        }
        await operation.update({
            ...details,
            status: expected,
            completed_at: new Date(),
            error_code: null
        }, {transaction});
        return operation;
    });
    if(recordFailure&&applied.kind==='DEPOSIT'&&expected==='FAILED'){
        Payment.findByPk(applied.domain_id,{attributes:['wallet_user_id','ip_address']}).then(payment=>require('./securityMonitoring').record('payment_failure',{userId:payment?.wallet_user_id||null,operationId:applied.id,ip:payment?.ip_address,route:'payments/mobile'})).catch(()=>{});
    }
    if(finishedWithdrawal)Promise.resolve().then(()=>require('./platformEarnings').notifyOutcome(finishedWithdrawal)).catch(()=>{});
    return applied;
}

async function organizerSuspended(organizerId, transaction) {
    // Account restriction changes acquire this same user lock before writing.
    const user = await User.findByPk(organizerId, {transaction, lock: transaction.LOCK.UPDATE});
    if (!user) throw failure('Organisateur introuvable.', 409);
    const [restrictions] = await sequelize.query('SELECT suspended FROM user_restrictions WHERE user_id = :id', {
        replacements: {id: organizerId}, transaction
    });
    return restrictions[0]?.suspended === true;
}

function suspendedPayout() {
    return Object.assign(failure('Organisateur suspendu. Les fonds restent réservés.', 403), {code: 'PAYOUT_ORGANIZER_SUSPENDED'});
}

// Relu sous le verrou de l'organisateur, que prend aussi le lancement d'un remboursement de votants.
async function payoutBlocked(organizerId, withdrawalId, transaction) {
    if (await organizerSuspended(organizerId, transaction)) return suspendedPayout();
    const [indebted] = await sequelize.query(`SELECT 1 FROM withdrawals w WHERE w.id=:id AND ${require('./withdrawalScope').organizerSql('w')}
      AND EXISTS(SELECT 1 FROM organizer_debts d WHERE d.organizer_id=w.organizer_id AND d.kind IN ('refund','refund_fee') AND d.paid_fcfa<d.amount_fcfa)`,
      {replacements: {id: withdrawalId}, transaction, type: sequelize.QueryTypes.SELECT, logging: false});
    return indebted ? Object.assign(failure('Les gains de cet organisateur règlent d’abord un remboursement de votants.', 409), {code: 'ORGANIZER_DEBT'}) : null;
}

async function initiatePayout(operation, organizerId) {
    const attempt = await sequelize.transaction(async transaction => {
        const blocked = await payoutBlocked(organizerId, operation.domain_id, transaction);
        if (blocked) return {blocked};
        // Keep suspension and debts serialized until the outbound request has resolved.
        return {result: await startProviderRequest(operation, transaction)};
    });
    if (!attempt.blocked) return attempt.result;

    await restoreUnsent(operation.id);
    throw attempt.blocked;
}

async function restoreUnsent(operationId) {
    // This dispatcher proved it did not call KPay. Release the user lock
    // before taking the operation lock in order to preserve lock ordering.
    await sequelize.transaction(async transaction => {
        const row = await KpayOperation.findByPk(operationId, {transaction, lock: transaction.LOCK.UPDATE});
        if (row.status === 'INITIATING' && !row.provider_id && !row.last_event) {
            await row.update({status: 'CREATED', started_at: null}, {transaction});
        }
    });
}

function managedOperation(operation) {
    return process.env.PAYMENT_PROVIDER_MANAGER_ENABLED === 'true' || Boolean(operation.pricing_snapshot?.provider_selection);
}

function operationClient(operation) {
    if (!operation.pricing_snapshot?.provider_selection) return client;
    const adapter = require('./paymentProviders/manager').operationAdapter(operation);
    return {
        initiateWithdrawal: payload => adapter.initiate('payout',payload,operation),
        initiatePayment: payload => adapter.initiate('deposit',payload,operation),
        getPayment: id => adapter.lookup(id,operation)
    };
}

async function startProviderRequest(operation, transaction) {
    if (managedOperation(operation)) {
        await require('./paymentProviders/manager').assertDispatch(operation,transaction);
    }
    if(operation.kind==='PAYOUT'){
        const [[manualPending]]=await sequelize.query("SELECT EXISTS(SELECT 1 FROM withdrawal_manual_settlements WHERE withdrawal_id=:id AND status='pending') AS pending",
          {replacements:{id:operation.domain_id},transaction});
        if(manualPending?.pending)throw Object.assign(new Error('Un règlement manuel attend une validation indépendante.'),{status:409,code:'MANUAL_SETTLEMENT_PENDING'});
    }
    if(operation.kind==='PAYOUT'&&operation.pricing_snapshot?.policy===sponsored.POLICY){
        const selection=operation.pricing_snapshot.provider_selection;
        await sequelize.query('SELECT pg_advisory_xact_lock(hashtextextended(:account,0))',{replacements:{account:selection.account_id},transaction});
        const withdrawal=await Withdrawal.findByPk(operation.domain_id,{transaction});
        try{
            await sponsored.checkFunding(operation.pricing_snapshot,transaction,true,withdrawal.id,withdrawal.id);
            await sponsored.checkTreasury(operation.pricing_snapshot,operation.id);
        }catch(error){if(error.status===503){error.preSendCode=error.code||'PAYOUT_TREASURY_INSUFFICIENT';error.code='NO_PAYMENT_PROVIDER';}throw error;}
    }
    if(operation.kind==='VOTE_REFUND'){
        await sequelize.query('SELECT pg_advisory_xact_lock(hashtextextended(:account,0))',{replacements:{account:operation.pricing_snapshot.provider_selection.account_id},transaction});
        try{await sponsored.checkTreasury(operation.pricing_snapshot,operation.id);}
        catch(error){if(error.status===503){error.preSendCode=error.code||'PAYOUT_TREASURY_INSUFFICIENT';error.code='NO_PAYMENT_PROVIDER';}throw error;}
    }
    const selected = operationClient(operation);
    return outgoing(operation.kind)
        ? selected.initiateWithdrawal(operation.request_payload)
        : selected.initiatePayment(operation.request_payload);
}

async function dispatch(operationId,excludedCapability=null) {
    let organizerId;
    const markUnsentBlock=async error=>{
        const candidate=error.preSendCode||error.code;
        const code=typeof candidate==='string'&&/^[A-Z0-9_]{1,64}$/.test(candidate)?candidate:'PRE_SEND_BLOCKED';
        await KpayOperation.update({error_code:code},{where:{id:operationId,status:'CREATED',started_at:null,provider_id:null}});
        const operation=await KpayOperation.findByPk(operationId,{attributes:['kind','domain_id'],logging:false});
        if(operation?.domain_id)await Withdrawal.update({technical_block_code:code},{where:{id:operation.domain_id,status:'processing'},logging:false});
        if(operation?.kind==='PAYOUT'&&['PAYOUT_TREASURY_INSUFFICIENT','PAYOUT_FEE_COVERAGE_INSUFFICIENT'].includes(code)){
          try{const op=await KpayOperation.findByPk(operationId);const settings=await require('./withdrawalReview').policy();if(op?.domain_id&&settings.email_notifications)await require('./withdrawalReview').enqueue(op.domain_id);}catch{}
        }
    };
    let operation;
    try { operation = await sequelize.transaction(async transaction => {
        const row = await KpayOperation.findByPk(operationId, {transaction, lock: transaction.LOCK.UPDATE});
        if (!row || row.status !== 'CREATED') return null;
        if (row.kind === 'DEPOSIT') {
            const {kpayVoteMode,unavailableKpayTotal}=require('./votePricing');
            const mode=kpayVoteMode();
            const confirmation=row.pricing_snapshot?.vote_confirmation;
            const sandbox=mode==='sandbox' && row.environment==='sandbox' && confirmation==='sandbox_unverified';
            const live=mode==='live' && row.environment==='production' && (!confirmation || confirmation==='live_unverified');
            if ((!sandbox && !live) || row.started_at || row.provider_id || row.last_event) {
                throw unavailableKpayTotal();
            }
        }
        if(row.environment!==(row.pricing_snapshot?.provider_selection?.provider_code==='campay'?require('./paymentProviders/runtime').environment():getConfig().mode))throw failure('Cette tentative appartient à un autre environnement de paiement.',409);
        if(!['DEPOSIT','PAYOUT','WALLET_TOPUP','VOTE_REFUND'].includes(row.kind))throw failure('Type d’opération inconnu',409);

        if (row.kind === 'PAYOUT') {
            const withdrawal = await Withdrawal.findByPk(row.domain_id, {transaction, lock: transaction.LOCK.UPDATE});
            if (withdrawal?.status !== 'processing') throw failure('Ce retrait n’est plus en cours de traitement.', 409);
            const manualPending=await sequelize.query("SELECT 1 FROM withdrawal_manual_settlements WHERE withdrawal_id=:id AND status='pending' LIMIT 1",
              {replacements:{id:withdrawal.id},transaction,type:sequelize.QueryTypes.SELECT,logging:false});
            if(manualPending.length)throw Object.assign(failure('Un règlement manuel attend une validation indépendante.',409),{code:'MANUAL_SETTLEMENT_PENDING'});
            await withdrawal.update({technical_block_code:null},{transaction});
            organizerId = withdrawal.organizer_id;
            const blocked = await payoutBlocked(organizerId, withdrawal.id, transaction);
            if (blocked) throw blocked;
            const provider = row.pricing_snapshot?.network || {mtn_momo: 'MTN_MOMO_CMR', orange_money: 'ORANGE_CMR'}[withdrawal.method];
            if (withdrawal.fee_policy === sponsored.POLICY) {
                await verifiedPayoutBeneficiary(withdrawal, transaction);
                const frozen = await sponsored.revalidate(withdrawal,row.id);
                if (!sponsored.matches(withdrawal, row.pricing_snapshot) ||
                    row.expected_amount !== frozen.gross || row.target_net !== frozen.net ||
                    row.request_payload?.amount !== frozen.gross || row.request_payload?.provider !== frozen.network ||
                    row.request_payload?.phoneNumber !== withdrawal.destination_phone) throw sponsored.changed();
                await sponsored.assertReserved(withdrawal, transaction);
            } else if (withdrawal.fee_policy === 'recipient_pays_v2') {
                await verifiedPayoutBeneficiary(withdrawal, transaction);
                if (row.expected_amount !== withdrawal.amount_fcfa || row.request_payload?.amount !== withdrawal.amount_fcfa ||
                    row.request_payload?.phoneNumber !== withdrawal.destination_phone || row.request_payload?.provider !== provider ||
                    !Number.isSafeInteger(withdrawal.net_fcfa) || !Number.isSafeInteger(withdrawal.fee_fcfa) ||
                    withdrawal.net_fcfa < 1 || withdrawal.fee_fcfa < 0 || withdrawal.net_fcfa + withdrawal.fee_fcfa !== withdrawal.amount_fcfa) {
                    throw failure('Les coordonnées ou le récapitulatif du transfert ont changé. Aucun transfert lancé.', 409);
                }
                // Older admin handlers set target_net to the reserved amount. The frozen
                // recipient-pays contract is authoritative for the new withdrawal policy.
                await row.update({target_net: withdrawal.net_fcfa}, {transaction});
            } else {
                if (row.started_at || row.provider_id || row.last_event) {
                    throw failure('Une tentative de transfert existe déjà. Vérifiez son résultat auprès de KPay.', 409);
                }
                const beneficiary = await verifiedHistoricalBeneficiary(withdrawal, transaction);
                if (!provider || row.request_payload?.provider !== provider || row.request_payload?.phoneNumber !== beneficiary.phone) {
                    throw failure('Les coordonnées de l’envoi ne correspondent pas au bénéficiaire validé. Annulez le retrait.', 409);
                }
            }
        }
        if (row.kind==='WALLET_TOPUP'&&row.pricing_snapshot?.fee_policy&&row.pricing_snapshot.fee_policy===require('./walletTopupPricing').POLICY) {
            await require('./votenowFees').requireTopupAccounting(transaction);
        }
        if (managedOperation(row)) {
            const manager=require('./paymentProviders/manager');
            if(excludedCapability&&row.pricing_snapshot?.provider_selection?.capability_id===excludedCapability)
                await manager.replaceUnsentDeposit(row,transaction,excludedCapability);
            try{await manager.assertDispatch(row,transaction);}
            catch(error){
                if(error.code!=='NO_PAYMENT_PROVIDER'||outgoing(row.kind))throw error;
                await manager.replaceUnsentDeposit(row,transaction,excludedCapability);
                await manager.assertDispatch(row,transaction);
            }
        }
        await row.update({status: 'INITIATING', started_at: new Date(),error_code:null}, {transaction});
        return row;
    }); } catch(error) {
        await markUnsentBlock(error).catch(()=>{});
        throw error;
    }
    if (!operation) return;
    let result;
    try {
        result = operation.kind === 'PAYOUT'
            ? await initiatePayout(operation, organizerId)
            : managedOperation(operation)
                ? await sequelize.transaction(transaction => startProviderRequest(operation,transaction))
                : await startProviderRequest(operation);
    } catch (error) {
        if (['PAYOUT_ORGANIZER_SUSPENDED','ORGANIZER_DEBT'].includes(error.code)) {
            if (error.code === 'ORGANIZER_DEBT') await markUnsentBlock(error).catch(()=>{});
            throw error;
        }
        const selection=operation.pricing_snapshot?.provider_selection;
        if ((!error.definitive||[401,403,429].includes(error.providerHttpStatus))&&error.code!=='NO_PAYMENT_PROVIDER'&&selection)
            await require('./paymentProviders/runtime').record(selection,false).catch(()=>{});
        if(error.code==='PROVIDER_PRE_SEND'){
            await restoreUnsent(operation.id);
            // Bascule de fournisseur : l'envoi reste imminent. Un error_code ici laisserait
            // pendingVotePayment autoriser une demande concurrente pendant la sélection.
            if(!outgoing(operation.kind)&&!excludedCapability&&selection?.capability_id)
                return dispatch(operationId,selection.capability_id);
            await markUnsentBlock({...error,preSendCode:error.preSendCode||'PROVIDER_AUTH_UNAVAILABLE'}).catch(()=>{});
            throw error;
        }
        if (error.code === 'NO_PAYMENT_PROVIDER') {
            await restoreUnsent(operation.id);
            await markUnsentBlock(error).catch(()=>{});
            throw error;
        }
        console.error('[kpay.dispatch]', {
            operationId: operation.id,
            externalId: operation.external_id,
            environment: operation.environment,
            providerHttpStatus: error.providerHttpStatus,
            definitive: error.definitive,
            providerErrorCode: error.providerErrorCode || null,
            providerErrorType: error.providerErrorType || null,
            message: error.message,
        });

        if (error.definitive && !outgoing(operation.kind)) {
            await applyEvent({
                event: 'payment.failed',
                status: 'FAILED',
                externalId: operation.external_id,
                paymentId: operation.provider_id || 'init-rejected',
                amount: operation.expected_amount
            }, true, false, operation.pricing_snapshot?.provider_selection?.provider_code || 'kpay');
        } else {
            await sequelize.transaction(async transaction => {
                const row = await KpayOperation.findByPk(operation.id, {transaction, lock: transaction.LOCK.UPDATE});
                if (outgoing(operation.kind) ? row.status === 'INITIATING' : !terminal.has(row.status)) await row.update({
                    status: 'UNKNOWN',
                    error_code: 'INIT_UNCERTAIN'
                }, {transaction});
            });
        }
        return;
    }
    let replay;
    let validAcknowledgement;
    await sequelize.transaction(async transaction => {
        const row = await KpayOperation.findByPk(operation.id, {transaction, lock: transaction.LOCK.UPDATE});
        if (outgoing(row.kind) && terminal.has(row.status)) return;
        if (!result || typeof result.id !== 'string' || result.externalId !== row.external_id ||
            (outgoing(row.kind) ? payoutAmount(result.amount) : Number(result.amount)) !== row.expected_amount ||
            (outgoing(row.kind) && (!result.id.trim() || (result.isTest != null && typeof result.isTest !== 'boolean') ||
                (result.currency != null && result.currency !== 'XAF') ||
                (result.provider != null && result.provider !== row.request_payload.provider) ||
                (result.phoneNumber != null && result.phoneNumber !== row.request_payload.phoneNumber))) ||
            (result.currency && result.currency !== 'XAF') ||
            (typeof result.isTest === 'boolean' && result.isTest !== (row.environment === 'sandbox')) ||
            (row.provider_id && row.provider_id !== result.id)) {
            validAcknowledgement=false;
            if (outgoing(row.kind) ? row.status === 'INITIATING' : !terminal.has(row.status)) await row.update({
                status: 'UNKNOWN',
                error_code: 'INIT_RESPONSE_MISMATCH'
            }, {transaction});
            return;
        }
        validAcknowledgement=true;
        if (row.kind==='WALLET_TOPUP'&&terminal.has(row.status)) return;
        const changes = {provider_id: result.id, provider_reference: result.reference || null};
        if (outgoing(row.kind) && ['FAILED', 'CANCELLED'].includes(result.status)) {
            if (row.status === 'INITIATING') await row.update({...changes, status: 'UNKNOWN', error_code: 'INIT_UNCERTAIN'}, {transaction});
            return;
        }
        // L'URL n'est jamais une preuve de paiement. Seul le webhook signé crédite les votes.
        if (['DEPOSIT','WALLET_TOPUP'].includes(row.kind) && (result.mode === 'GATEWAY' || result.gatewayUrl)) {
            let checkout;
            try {
                checkout = new URL(result.gatewayUrl);
                if (checkout.protocol !== 'https:' || !checkout.hostname || checkout.username || checkout.password) throw new Error('URL invalide');
            } catch (_) {
                await row.update({status: 'UNKNOWN', error_code: 'GATEWAY_URL_MISSING'}, {transaction});
                return;
            }
            changes.pricing_snapshot = {...(row.pricing_snapshot || {}), checkout_url: checkout.toString()};
        }
        const fee = outgoing(row.kind) ? payoutAmount(result.feeAmount) : optionalAmount(result.feeAmount);
        const net = outgoing(row.kind) ? payoutAmount(result.netAmount) : optionalAmount(result.netAmount);
        if (fee !== null) changes.provider_fee = fee;
        if (net !== null) changes.provider_net = net;
        if (!terminal.has(row.status) && row.status !== 'AWAITING_DETAILS') changes.status = 'PENDING';
        await row.update(changes, {transaction});
        if (row.kind === 'DEPOSIT') await Payment.update({provider_ref: result.reference || result.id}, {
            where: {id: row.domain_id},
            transaction
        });
        // Seul le webhook signé déclenche le succès, même si l'init annonce COMPLETED.
        if (row.status === 'AWAITING_DETAILS' && row.last_event) replay = row.last_event;
    });
    if(validAcknowledgement!==undefined&&operation.pricing_snapshot?.provider_selection)
        await require('./paymentProviders/runtime').record(operation.pricing_snapshot.provider_selection,validAcknowledgement).catch(()=>{});
    if (replay) await applyEvent(replay,false,false,operation.pricing_snapshot?.provider_selection?.provider_code || 'kpay');
}

// Une réponse de consultation authentifiée par nos clés KPay peut servir à
// réconcilier, à condition de vérifier strictement les identifiants et montants.
const lastLookup = new Map();

async function reconcileDeposit(operationId) {
    const operation = await KpayOperation.findByPk(operationId);
    const refund = operation?.kind === 'VOTE_REFUND';
    if (!operation || !(refund||['DEPOSIT','WALLET_TOPUP'].includes(operation.kind)) || !operation.provider_id ||
        (!['PENDING', 'UNKNOWN', 'INITIATING'].includes(operation.status)&&!resumableWalletNetCheck(operation)&&
         !(refund&&(operation.status==='AWAITING_DETAILS'||operation.error_code==='PAYOUT_FAILURE_UNVERIFIED')))) return;
    const now = Date.now();
    if (now - (lastLookup.get(operationId) || 0) < 15000) return;
    lastLookup.set(operationId, now);
    try {
        if(operation.pricing_snapshot?.provider_selection?.provider_code==='campay')return await reconcileCamPay(operation,operation.provider_id);
        const response = await operationClient(operation).getPayment(operation.provider_id);
        // Le GET officiel renvoie directement l'objet paiement.
        const data = response?.data?.payment ?? response?.payment ?? response?.data ?? response;
        if (!data || data.id !== operation.provider_id ||
            data.externalId !== operation.external_id ||
            Number(data.amount) !== Number(operation.expected_amount) ||
            data.currency !== 'XAF' ||
            (typeof data.isTest === 'boolean' && data.isTest !== (operation.environment === 'sandbox')) ||
            (data.provider && data.provider !== operation.request_payload.provider) ||
            (data.phoneNumber && normalizePhone(data.phoneNumber) !== operation.request_payload.phoneNumber)) {
            console.warn('[kpay.reconcile] Réponse incohérente ou incomplète', {
                operationId,
                providerIdMatches: data?.id === operation.provider_id,
                externalIdMatches: data?.externalId === operation.external_id,
                amountMatches: Number(data?.amount) === Number(operation.expected_amount),
                currency: data?.currency,
                provider: data?.provider,
                status: data?.status
            });
            return;
        }
        const type = refund ? 'payout' : 'payment';
        const events = {COMPLETED: `${type}.completed`, FAILED: `${type}.failed`, CANCELLED: `${type}.cancelled`};
        if (!events[data.status]) {
            console.info('[kpay.reconcile] Statut non terminal', {operationId, providerStatus: data.status});
            return;
        }
        const applied=await applyEvent({
            event: events[data.status], status: data.status,
            externalId: data.externalId, paymentId: data.id,
            reference: data.reference, amount: data.amount,
            currency: data.currency, isTest: data.isTest,
            provider: data.provider, phoneNumber: data.phoneNumber,
            feeAmount: data.feeAmount, netAmount: data.netAmount,
            failureReason: typeof data.failureReason === 'string' ? data.failureReason.slice(0, 1000) : null,
        },false,true,operation.pricing_snapshot?.provider_selection?.provider_code || 'kpay');
        console.info('[kpay.reconcile] Résultat local', {operationId,providerStatus:data.status,localStatus:applied.status,errorCode:applied.error_code||null});
        return applied;
    } catch (error) {
        console.warn('[kpay.reconcile]', {
            operationId, code: error.code || null,
            providerHttpStatus: error.providerHttpStatus || null
        });
    }
}

async function reconcileCamPay(operation,id){
    if(operation.pricing_snapshot?.provider_selection?.provider_code!=='campay'||
       (operation.provider_id&&operation.provider_id!==id))throw failure('Référence incohérente.',409);
    const data=await operationClient(operation).getPayment(id);
    const expected=operation.request_payload;
    if(data.id!==id||data.externalId!==operation.external_id||data.amount!==operation.expected_amount||
       data.currency!=='XAF'||data.provider!==expected.provider||!data.phoneNumber||
       normalizePhone(data.phoneNumber)!==expected.phoneNumber)throw failure('Confirmation incohérente.',409);
    if(!['COMPLETED','FAILED'].includes(data.status))return operation;
    return applyEvent({...data,paymentId:id,event:`${outgoing(operation.kind)?'payout':'payment'}.${data.status.toLowerCase()}`},false,true,'campay');
}

module.exports = {reconcileCamPay,operationClient,hash, payoutQuote, dispatch, applyEvent, optionalAmount, failure, reconcileDeposit};
