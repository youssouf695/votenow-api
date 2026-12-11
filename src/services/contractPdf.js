const PDFDocument=require('pdfkit');
const path=require('node:path');
const fs=require('node:fs');
const logo=path.join(__dirname,'../assets/votenow-logo.png');

function generate(contract,signature=null){
 return new Promise((resolve,reject)=>{
  const doc=new PDFDocument({size:'A4',margin:52,bufferPages:true,info:{
   Title:contract.title,Author:'VoteNow',Subject:`Contrat ${contract.id} · version ${contract.version}`,
   CreationDate:signature?.signed_at?new Date(signature.signed_at):new Date(contract.sent_at||Date.now())
  }}),chunks=[];
  doc.on('data',chunk=>chunks.push(chunk));
  doc.on('error',reject);
  doc.on('end',()=>resolve(Buffer.concat(chunks)));
  const left=doc.page.margins.left,width=doc.page.width-left-doc.page.margins.right;
  if(fs.existsSync(logo))doc.image(logo,left,34,{fit:[54,54]});
  doc.fillColor('#173a30').font('Helvetica-Bold').fontSize(21).text('VoteNow',left+(fs.existsSync(logo)?64:0),44,{continued:false});
  doc.fillColor('#66756f').font('Helvetica').fontSize(8).text(contract.document_label||'CONTRAT ORGANISATEUR',left+(fs.existsSync(logo)?64:0),72);
  doc.moveTo(left,101).lineTo(left+width,101).lineWidth(0.8).strokeColor('#c8d1cc').stroke();
  doc.moveDown(2.6).fillColor('#173a30').font('Helvetica-Bold').fontSize(18).text(contract.title,{width});
  doc.moveDown(0.4).fillColor('#50615a').font('Helvetica').fontSize(9)
   .text(`Référence ${contract.id}   ·   Version ${contract.version}`,{width});
  if(contract.campaign_title)doc.moveDown(0.3).text(`${contract.document_label==='CONVENTION PARTENAIRE'?'Programme':'Campagne'} : ${contract.campaign_title}`,{width});
  doc.text(`Organisateur : ${contract.organizer_name||'—'}`,{width});
  if(contract.commission_rate!=null)doc.text(`Commission applicable : ${Number(contract.commission_rate).toLocaleString('fr-FR')} %`,{width});
  if(contract.sent_at)doc.text(`Émis le : ${new Date(contract.sent_at).toLocaleString('fr-FR',{timeZone:'UTC'})} UTC`,{width});
  doc.moveDown(1).moveTo(left,doc.y).lineTo(left+width,doc.y).lineWidth(0.5).strokeColor('#d8dfdb').stroke();
  doc.moveDown(1).fillColor('#19251f').font('Helvetica').fontSize(10.5).text(contract.rendered||contract.body||'',{width,lineGap:4,paragraphGap:7,align:'left'});
  if(signature){
   doc.moveDown(1.5).fillColor('#173a30').font('Helvetica-Bold').fontSize(12).text('Preuve d’acceptation électronique');
   doc.moveDown(0.4).fillColor('#24322b').font('Helvetica').fontSize(9.5)
    .text(`Signataire authentifié : ${signature.signer_name} (${signature.signer_email})`,{width})
    .text(`Date de consentement : ${new Date(signature.signed_at).toLocaleString('fr-FR',{timeZone:'UTC'})} UTC`,{width})
    .text(`Empreinte du document accepté : ${signature.document_digest}`,{width,characterSpacing:0.1});
   doc.moveDown(0.8).fillColor('#526159').fontSize(8.5)
    .text('Consentements enregistrés : lecture intégrale, habilitation à engager l’organisation, acceptation des conditions financières et consentement à la signature électronique.',{width,lineGap:3});
  }
  doc.end();
 });
}
module.exports={generate};
