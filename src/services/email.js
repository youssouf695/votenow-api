const axios=require('axios');
const {renderOtpEmail}=require('../templates/transactionalEmail');
async function sendTransactionalEmail(to,content,fullName){
 if(!process.env.BREVO_API_KEY||!process.env.BREVO_SENDER)throw Object.assign(new Error('Envoi email non configuré'),{status:503});
 try {
  const response=await axios.post('https://api.brevo.com/v3/smtp/email',{
   sender:{name:'VoteNow',email:process.env.BREVO_SENDER},
   to:[{email:to,name:fullName}],
   ...content,
  },{timeout:15000,maxRedirects:0,headers:{'api-key':process.env.BREVO_API_KEY,'Content-Type':'application/json'}});
  return response.data;
 } catch(error) {
  console.error('[email.delivery]',{status:error.response?.status||null});
  throw Object.assign(new Error('L’e-mail n’a pas pu être envoyé. Réessayez plus tard.'),{status:503});
 }
}

exports.sendTransactionalEmail=sendTransactionalEmail;
exports.sendVerificationEmail=(to,code,fullName,{kind='verification',language='fr',expiryMinutes}={})=>
 sendTransactionalEmail(to,renderOtpEmail({kind,language,name:fullName,code,expiryMinutes}),fullName);
