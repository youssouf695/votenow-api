const express = require('express')
const multer = require('multer')
const { auth } = require('../middleware/auth')
const userController = require('../controllers/userController')

const router = express.Router()
const upload = multer({ dest: 'uploads/' })

// Upload avatar
router.post('/avatar', auth, upload.single('avatar'), userController.uploadAvatar)
const templateAction=action=>[auth,async(req,res)=>{res.set('Cache-Control','no-store, private');try{res.json(await action(require('../services/presentationTemplates'),req))}catch(error){res.status(error.status||503).json({error:error.status?error.message:'Modèles indisponibles.'})}}]
router.get('/me/presentation-templates',...templateAction((s,req)=>s.list(req.user)))
router.post('/me/presentation-templates',...templateAction((s,req)=>s.create(req.user,req.body)))
router.patch('/me/presentation-templates/:id',...templateAction((s,req)=>s.rename(req.user,req.params.id,req.body)))
router.post('/me/presentation-templates/:id/duplicate',...templateAction((s,req)=>s.duplicate(req.user,req.params.id)))
router.delete('/me/presentation-templates/:id',...templateAction((s,req)=>s.remove(req.user,req.params.id)))
router.get('/me/media', auth, async (req,res)=>{res.set('Cache-Control','no-store, private');try{res.json(await require('../services/mediaLibrary').list(req.user))}catch{res.status(503).json({error:'Bibliothèque indisponible.'})}})

module.exports = router