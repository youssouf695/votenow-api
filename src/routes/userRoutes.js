const express = require('express')
const multer = require('multer')
const { auth } = require('../middleware/auth')
const userController = require('../controllers/userController')

const router = express.Router()
const upload = multer({ dest: 'uploads/' })

// Upload avatar
router.post('/avatar', auth, upload.single('avatar'), userController.uploadAvatar)
router.get('/me/media', auth, async (req,res)=>{res.set('Cache-Control','no-store, private');try{res.json(await require('../services/mediaLibrary').list(req.user))}catch{res.status(503).json({error:'Bibliothèque indisponible.'})}})

module.exports = router