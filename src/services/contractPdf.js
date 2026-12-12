const PDFDocument=require('pdfkit');
const path=require('node:path');
const fs=require('node:fs');

const logo=path.join(__dirname,'../assets/votenow-contract-logo.png');
const colors={ink:'#17313A',muted:'#64747A',gold:'#C6A04A',line:'#DCE3E2',surface:'#F4F6F6'};

function dateLabel(value){
 if(!value)return null;
 const date=new Date(value);
 return Number.isNaN(date.getTime())?null:`${date.toLocaleString('fr-FR',{timeZone:'UTC'})} UTC`;
}

function drawHeader(doc,contract){
 const {left,right}=doc.page.margins,width=doc.page.width-left-right;
 const x=doc.x,y=doc.y;
 doc.save();
 doc.roundedRect(left,27,106,52,9).fill(colors.ink);
 if(fs.existsSync(logo))doc.image(logo,left+7,30,{fit:[92,46],align:'center',valign:'center'});
 doc.fillColor(colors.ink).font('Helvetica-Bold').fontSize(8).text('VOTENOW  /  CONTRATS',left+126,38,{width:width-126,align:'right',characterSpacing:1.1});
 doc.fillColor(colors.muted).font('Helvetica').fontSize(8).text(contract.document_label||'Contrat organisateur',left+126,54,{width:width-126,align:'right'});
 doc.moveTo(left,91).lineTo(left+width,91).lineWidth(1.2).strokeColor(colors.gold).stroke();
 doc.restore();
 doc.x=x;doc.y=y;
}

function drawFooter(doc,contract,preview,page,total){
 const {left,right}=doc.page.margins,width=doc.page.width-left-right;
 const y=doc.page.height-48;
 const bottomMargin=doc.page.margins.bottom;
 doc.page.margins.bottom=0;
 doc.save();
 doc.moveTo(left,y).lineTo(left+width,y).lineWidth(.55).strokeColor(colors.line).stroke();
 const note=preview?'APERÇU NON CONTRACTUEL · AUCUNE SIGNATURE APPOSÉE':`Référence ${contract.id} · Version ${contract.version}`;
 doc.fillColor(colors.muted).font('Helvetica').fontSize(7.5).text(note,left,y+9,{width:width-70,lineBreak:false,ellipsis:true});
 doc.fillColor(colors.muted).font('Helvetica').fontSize(7.5).text(`${page} / ${total}`,left+width-60,y+9,{width:60,align:'right',lineBreak:false});
 doc.restore();
 doc.page.margins.bottom=bottomMargin;
}

function metadata(contract){
 const values=[
  ['Référence',contract.id],
  ['Version',contract.version],
  ['Type',contract.document_label||'Contrat organisateur'],
  contract.campaign_title?['Campagne',contract.campaign_title]:null,
  contract.commission_rate!=null?['Commission VoteNow',`${Number(contract.commission_rate).toLocaleString('fr-FR')} %`]:null,
  contract.organizer_name?['Organisateur',contract.organizer_name]:null,
  dateLabel(contract.sent_at||contract.created_at)?['Établissement',dateLabel(contract.sent_at||contract.created_at)]:null
 ].filter(Boolean);
 return values;
}

function drawMetadata(doc,contract,width){
 const rows=metadata(contract),x=doc.page.margins.left,y=doc.y,rowH=22,pad=10;
 const height=rows.length*rowH;
 doc.save();
 doc.roundedRect(x,y,width,height,5).fill(colors.surface);
 rows.forEach(([label,value],index)=>{
  const rowY=y+index*rowH;
  if(index)doc.moveTo(x+pad,rowY).lineTo(x+width-pad,rowY).lineWidth(.35).strokeColor(colors.line).stroke();
  doc.fillColor(colors.muted).font('Helvetica').fontSize(8).text(label,x+pad,rowY+7,{width:132,height:12});
  doc.fillColor(colors.ink).font('Helvetica-Bold').fontSize(8.7).text(String(value),x+151,rowY+6,{width:width-161,height:13,ellipsis:true});
 });
 doc.restore();
 doc.x=x;
 doc.y=y+height;
}

function drawBody(doc,body,width){
 const left=doc.page.margins.left;
 const pageBottom=()=>doc.page.height-doc.page.margins.bottom;
 const lines=String(body||'').replace(/\r\n?/g,'\n').split('\n');
 for(let index=0;index<lines.length;index++){
  const sourceLine=lines[index];
  const line=sourceLine.trim();
  if(!line){
   if(doc.y+10>pageBottom())doc.addPage();
   doc.x=left;doc.moveDown(.48);continue;
  }
  const isArticle=/^Article\s+\d+\b/i.test(line);
  const isSection=/^(?:CONDITIONS\b|CONSENTEMENT\b|APPROBATION\b|ANNEXE\b)/i.test(line);
  if(isArticle||isSection){
   const headingFont=isSection?'Helvetica-Bold':'Helvetica-Bold';
   const headingSize=isSection?9.5:10.5;
   const headingWidth=isSection?width-18:width;
   const headingHeight=doc.heightOfString(line,{width:headingWidth,font:headingFont,fontSize:headingSize,lineGap:2});
   if(doc.y+headingHeight+(isSection?55:42)>pageBottom())doc.addPage();
   doc.x=left;doc.moveDown(isSection ? .65 : .42);
   if(isSection){
    const y=doc.y;
    doc.roundedRect(doc.page.margins.left,y-2,width,22,3).fill('#EEF2F1');
    doc.fillColor(colors.ink).font('Helvetica-Bold').fontSize(9.5).text(line,left+9,y+4,{width:width-18,lineGap:2});
    doc.y=y+25;
   }else{
    doc.fillColor(colors.ink).font('Helvetica-Bold').fontSize(10.5).text(line,left,doc.y,{width,lineGap:2,paragraphGap:3});
   }
   continue;
  }
  const nextIsHeading=/^(?:Article\s+\d+\b|CONDITIONS\b|CONSENTEMENT\b|APPROBATION\b|ANNEXE\b)/i.test(lines[index+1]?.trim()||'');
  const paragraphHeight=doc.heightOfString(line,{width,font:'Helvetica',fontSize:9.5,lineGap:3});
  if(nextIsHeading&&doc.y+paragraphHeight>pageBottom())doc.addPage();
  doc.x=left;
  doc.fillColor('#293A40').font('Helvetica').fontSize(9.5).text(line,left,doc.y,{width,lineGap:3,paragraphGap:5,align:'justify'});
 }
}

function drawSignatureProof(doc,signature,width){
 const needed=130;
 if(doc.y+needed>doc.page.height-doc.page.margins.bottom)doc.addPage();
 doc.moveDown(1.1);
 const y=doc.y,x=doc.page.margins.left;
 doc.roundedRect(x,y,width,needed,5).fill(colors.surface);
 doc.fillColor(colors.ink).font('Helvetica-Bold').fontSize(11).text('Preuve d’acceptation électronique',x+13,y+13,{width:width-26});
 doc.fillColor(colors.ink).font('Helvetica-Bold').fontSize(9).text(signature.signer_name,x+13,y+39,{width:width-26});
 doc.fillColor(colors.muted).font('Helvetica').fontSize(8.5)
  .text(signature.signer_email,x+13,y+54,{width:width-26})
  .text(`Consentement enregistré le ${dateLabel(signature.signed_at)}`,x+13,y+68,{width:width-26})
  .text(`Empreinte du document accepté : ${signature.document_digest}`,x+13,y+84,{width:width-26,characterSpacing:.05});
 doc.fillColor(colors.muted).font('Helvetica').fontSize(7.5)
  .text('Consentements enregistrés : lecture intégrale, habilitation à engager l’organisation, acceptation des conditions financières et consentement à la signature électronique.',x+13,y+101,{width:width-26,lineGap:2});
 doc.y=y+needed;
}

function generate(contract,signature=null,options={}){
 const preview=options.preview===true;
 return new Promise((resolve,reject)=>{
  const doc=new PDFDocument({size:'A4',margin:{top:112,left:52,right:52,bottom:70},bufferPages:true,info:{
   Title:contract.title,Author:'VoteNow',Subject:`Contrat ${contract.id} · version ${contract.version}`,
   CreationDate:signature?.signed_at?new Date(signature.signed_at):new Date(contract.sent_at||contract.created_at||Date.now())
  }}),chunks=[];
  doc.on('data',chunk=>chunks.push(chunk));
  doc.on('error',reject);
  doc.on('end',()=>resolve(Buffer.concat(chunks)));

  drawHeader(doc,contract);
  doc.on('pageAdded',()=>drawHeader(doc,contract));
  const left=doc.page.margins.left,width=doc.page.width-left-doc.page.margins.right;
  doc.y=112;
  doc.fillColor(colors.muted).font('Helvetica-Bold').fontSize(8).text(preview?'MODÈLE CONTRACTUEL · APERÇU':'CONTRAT · VERSION APPLICABLE',{width,characterSpacing:.7});
  doc.moveDown(.45);
  doc.fillColor(colors.ink).font('Helvetica-Bold').fontSize(20).text(contract.title,{width,lineGap:2});
  doc.moveDown(.9);
  drawMetadata(doc,contract,width);
  doc.x=left;
  doc.moveDown(1.1);
  drawBody(doc,contract.rendered||contract.body||'',width);
  if(signature)drawSignatureProof(doc,signature,width);

  const range=doc.bufferedPageRange();
  for(let i=range.start;i<range.start+range.count;i++){
   doc.switchToPage(i);
   drawFooter(doc,contract,preview,i+1,range.count);
  }
  doc.end();
 });
}

module.exports={generate};
