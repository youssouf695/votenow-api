// Modèle standard des contrats organisateurs.
// Sans option : affiche le contenu à valider, les informations manquantes et son code, sans rien modifier.
// --activer=<code> : enregistre exactement le contenu validé. Relançable sans effet supplémentaire.
const db=require('../src/config/database');
const contracts=require('../src/services/organizerContracts');
const information=require('../references/contrats/informations-votenow.json');
const code=process.argv.find(value=>value.startsWith('--activer='))?.split('=')[1];
(async()=>{
  const preview=contracts.standardPreview(information);
  if(code===undefined){
    console.log(`${preview.title}\n\n${preview.body}\n`);
    if(preview.missing.length) console.log(`Activation impossible. À compléter dans references/contrats/informations-votenow.json : ${preview.missing.join(', ')}`);
    else console.log(`Après validation : node scripts/init-organizer-contract-template.js --activer=${preview.code}`);
    return;
  }
  const result=await contracts.initializeStandard(information,code);
  console.log(result.changed?'Modèle standard activé.':'Modèle standard déjà actif : aucune modification.');
})().catch(error=>{console.error(error.status?error.message:error.original?.code||error.message);process.exitCode=1})
  .finally(()=>db.close());
