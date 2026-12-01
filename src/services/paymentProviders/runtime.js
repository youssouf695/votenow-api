const db=require('../../config/database');
const q=async(sql,replacements={},transaction)=>(await db.query(sql,{replacements,transaction}))[0];
async function getPolicy(transaction) {
 const [policy]=await q('SELECT * FROM provider_routing_policy',{},transaction);
 if(!policy)throw Object.assign(new Error('Politique de routage indisponible.'),{status:503});
 return policy;
}
const environment=()=> (process.env.KPAY_MODE||'sandbox').trim();
function routingHealth(row,now=Date.now()){
 const age=now-Date.parse(row.health_updated_at);
 const decay=Number.isFinite(age)?Math.max(0,Math.floor(age/(row.cooldown_seconds*1000))):0;
 const rawFailures=Number(row.failures||0);
 const suspended=age>=0&&age<row.cooldown_seconds*1000&&rawFailures>=row.failure_threshold;
 const failures=Math.max(0,rawFailures-decay);
 return {suspended,failures,effective_priority:Number(row.priority)+failures};
}
async function record(selection,success) {
 if(!selection?.capability_id)return;
 const {failure_threshold:threshold,cooldown_seconds:cooldown}=await getPolicy();
 await q(`INSERT INTO provider_runtime_health(capability_id,failures,suspended_until)
 VALUES(:id,CASE WHEN :success THEN 0 ELSE 1 END,
   CASE WHEN NOT :success AND :threshold=1 THEN now()+make_interval(secs=>:cooldown) END)
 ON CONFLICT(capability_id) DO UPDATE SET
  failures=CASE WHEN :success THEN greatest(provider_runtime_health.failures-1,0)
   WHEN provider_runtime_health.updated_at<now()-make_interval(secs=>:cooldown*3) THEN 1
   ELSE least(provider_runtime_health.failures+1,100) END,
  suspended_until=CASE WHEN :success THEN NULL
   WHEN (CASE WHEN provider_runtime_health.updated_at<now()-make_interval(secs=>:cooldown*3)
      THEN 1 ELSE provider_runtime_health.failures+1 END)>=:threshold THEN now()+make_interval(secs=>:cooldown)
   ELSE provider_runtime_health.suspended_until END,
  updated_at=clock_timestamp()`,{id:selection.capability_id,success,threshold,cooldown});
}
const running=new Map();
async function balance(account,driver,{refresh=false}={}){
 const [cached]=await q('SELECT * FROM provider_balance_observations WHERE account_id=:id',{id:account.id});
 if(cached&&(!refresh||Date.now()-Date.parse(cached.observed_at)<15000))return cached;
 if(!refresh||!driver?.supports(account)||!driver.balance)return null;
 if(running.has(account.id))return running.get(account.id);
 const wait=(async()=>{
  const result=await driver.balance(account);
  if(!Number.isFinite(result?.total)||result.total<0)return null;
  const valid=value=>Number.isFinite(value)&&value>=0?value:null;
  const [observed]=await q(`INSERT INTO provider_balance_observations(account_id,total,mtn,orange)
    VALUES(:id,:total,:mtn,:orange) ON CONFLICT(account_id) DO UPDATE
    SET total=excluded.total,mtn=excluded.mtn,orange=excluded.orange,observed_at=clock_timestamp() RETURNING *`,
   {id:account.id,total:result.total,mtn:valid(result.mtn),orange:valid(result.orange)});
  return observed;
 })().finally(()=>running.delete(account.id));
 running.set(account.id,wait);
 return wait;
}
module.exports={routingHealth,record,balance,environment,getPolicy};
