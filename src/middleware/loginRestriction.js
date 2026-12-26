module.exports=async(req,res,next)=>{
 if(req.method!=='POST'||!['/login','/request-login-code','/verify-login-code'].includes(req.path))return next();
 try{
  const user=await require('../utils/loginIdentity').resolveLoginUser(req);
  if(user){const {access}=await require('../services/accountAccess').read(user.id);if(!['active','blocked'].includes(access))return res.status(401).json({error:'Email, téléphone, mot de passe ou code incorrect.'})}
  next();
 }catch{return res.status(503).json({error:'Connexion temporairement indisponible.'})}
};
