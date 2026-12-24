const express = require('express')
const fs = require('fs')
const router = express.Router()
const { protect, protectOptional } = require('../middleware/auth')
const youtube = require('../services/youtubeService')
const youtubeDownload = require('../services/youtubeDownloadService')
const YouTubeFavorite = require('../models/YouTubeFavorite')
const YouTubeHistory = require('../models/YouTubeHistory')
const SchoolPost = require('../models/SchoolPost')

const VIDEO_ID_RE = /^[\w-]{11}$/
const HISTORY_CAP = 100

// ── Rate-limit ciblé sur la recherche (Map mémoire par utilisateur/IP) ──
const RL_MAX = 30
const RL_WINDOW_MS = 60 * 1000
const rlHits = new Map()
function searchRateLimited(userOrIp) {
  const key = String(userOrIp || 'anon')
  const now = Date.now()
  const arr = (rlHits.get(key) || []).filter((t) => now - t < RL_WINDOW_MS)
  if (arr.length >= RL_MAX) { rlHits.set(key, arr); return true }
  arr.push(now); rlHits.set(key, arr); return false
}

// ── Rate-limit dédié au téléchargement (opération lourde : 8/min/utilisateur) ──
const DL_MAX = 8
const dlHits = new Map()
function downloadRateLimited(userOrIp) {
  const key = String(userOrIp || 'anon')
  const now = Date.now()
  const arr = (dlHits.get(key) || []).filter((t) => now - t < RL_WINDOW_MS)
  if (arr.length >= DL_MAX) { dlHits.set(key, arr); return true }
  arr.push(now); dlHits.set(key, arr); return false
}

// Traduit une erreur du service en réponse utilisateur explicite
function handleYtError(res, err) {
  const code = err && err.code
  if (code === 'noKey') {
    return res.status(503).json({ code: 'noKey', message: "L'API YouTube n'est pas encore configurée. Ajoutez votre clé API dans l'administration (Plateforme > Clés API)." })
  }
  if (code === 'keyInvalid') {
    return res.status(502).json({ code: 'keyInvalid', message: "La clé API YouTube est invalide ou restreinte dans Google Cloud Console. Veillez à activer 'YouTube Data API v3' sans restriction de domaine web." })
  }
  if (code === 'quotaExceeded') {
    return res.status(503).json({ code: 'quotaExceeded', message: "Le quota journalier de l'API YouTube a été atteint. Il se réinitialise à minuit." })
  }
  if (code === 'disabled') {
    return res.status(503).json({ code: 'disabled', message: "Le service vidéo est temporairement désactivé par l'administrateur." })
  }
  if (code === 'notFound') return res.status(404).json({ message: 'Vidéo introuvable.' })
  return res.status((err && err.status) || 500).json({ message: err?.message || 'Erreur du service vidéo.' })
}

// GET /api/youtube/categories — liste de catégories rapides (accessible publiquement)
router.get('/categories', protectOptional, (req, res) => {
  res.json({ success: true, categories: youtube.categories() })
})

// GET /api/youtube/search?q=&pageToken=&order=&duration= (accessible publiquement)
router.get('/search', protectOptional, async (req, res) => {
  try {
    const rateKey = req.user?._id || req.ip || 'anon'
    if (searchRateLimited(rateKey)) return res.status(429).json({ message: 'Trop de recherches. Réessayez dans un instant.' })
    const q = String(req.query.q || '').trim()
    const cfg = await youtube.resolveConfig()
    if (q && q.length > (cfg.maxSearchLen || 120)) return res.status(400).json({ message: 'Terme de recherche trop long.' })
    const data = await youtube.search({
      q,
      pageToken: String(req.query.pageToken || ''),
      order: String(req.query.order || 'relevance'),
      videoDuration: String(req.query.duration || ''),
    })
    res.json({ success: true, ...data })
  } catch (err) { handleYtError(res, err) }
})

// GET /api/youtube/videos/:videoId — détails d'une vidéo (accessible publiquement)
router.get('/videos/:videoId', protectOptional, async (req, res) => {
  try {
    if (!VIDEO_ID_RE.test(req.params.videoId)) return res.status(400).json({ message: 'Identifiant vidéo invalide.' })
    const video = await youtube.videoDetails(req.params.videoId)
    res.json({ success: true, video })
  } catch (err) { handleYtError(res, err) }
})

// GET /api/youtube/related/:videoId — vidéos similaires (accessible publiquement)
router.get('/related/:videoId', protectOptional, async (req, res) => {
  try {
    if (!VIDEO_ID_RE.test(req.params.videoId)) return res.status(400).json({ message: 'Identifiant vidéo invalide.' })
    const data = await youtube.related(req.params.videoId)
    res.json({ success: true, ...data })
  } catch (err) { handleYtError(res, err) }
})

// GET /api/youtube/ad-config — réglages publicité AdSense & AdMob (accessible publiquement)
router.get('/ad-config', protectOptional, async (req, res) => {
  try {
    const cfg = await youtube.resolveConfig()
    res.json({
      success: true,
      downloadEnabled: cfg.downloadEnabled !== false,
      adsenseClient: cfg.adsenseClient || '',
      adSlot: cfg.adSlot || '',
      adCountdown: Number(cfg.adCountdown) > 0 ? Number(cfg.adCountdown) : 5,
      admobEnabled: cfg.admobEnabled !== false,
      admobAppId: cfg.admobAppId || '',
      admobBannerSlot: cfg.admobBannerSlot || '',
      admobInterstitialSlot: cfg.admobInterstitialSlot || '',
      admobRewardedSlot: cfg.admobRewardedSlot || '',
    })
  } catch (err) {
    res.json({
      success: true,
      downloadEnabled: true,
      adsenseClient: '',
      adSlot: '',
      adCountdown: 5,
      admobEnabled: false,
      admobAppId: '',
      admobBannerSlot: '',
      admobInterstitialSlot: '',
      admobRewardedSlot: '',
    })
  }
})

// ───────────────────────── MOTEUR DE TÉLÉCHARGEMENT MULTI-FORMAT KATDTUBE (AUTONOME) ─────────────────────────
// POST /api/youtube/download/init — Démarre la préparation d'un fichier audio (M4A/MP3) ou vidéo (360p-1080p MP4)
router.post('/download/init', protectOptional, async (req, res) => {
  const { videoId, format, quality, title } = req.body || {}
  if (!VIDEO_ID_RE.test(String(videoId || ''))) return res.status(400).json({ message: 'Identifiant vidéo invalide.' })
  try {
    const cfg = await youtube.resolveConfig()
    if (cfg.downloadEnabled === false) return res.status(403).json({ message: 'Le téléchargement des vidéos est désactivé.' })
  } catch (_) {}
  const rateKey = req.user?._id || req.ip || 'anon'
  if (downloadRateLimited(rateKey)) return res.status(429).json({ message: 'Trop de requêtes de téléchargement. Réessayez dans un instant.' })

  try {
    const job = youtubeDownload.startDownloadJob(videoId, format, quality, title || '')
    res.json({ success: true, ...job })
  } catch (err) {
    console.error('[youtube] download init error:', err.message)
    res.status(err.status || 500).json({ success: false, message: err.message || "Impossible d'initialiser le téléchargement." })
  }
})

// GET /api/youtube/download/progress — Vérifie l'état de préparation pour la barre de progression KATDTUBE
router.get('/download/progress', protectOptional, async (req, res) => {
  const jobId = String(req.query.jobId || req.query.url || '').trim()
  if (!jobId) return res.status(400).json({ success: false, status: 'error', message: 'Identifiant de tâche manquant.' })

  const status = youtubeDownload.getJobStatus(jobId)
  if (!status) {
    return res.status(404).json({
      success: false,
      status: 'error',
      message: 'Tâche de téléchargement expirée ou introuvable. Veuillez relancer.',
    })
  }

  res.json({ success: true, ...status })
})

// GET /api/youtube/download-job/:jobId — Livre le fichier prêt (MP4/MP3/M4A) avec Content-Disposition: attachment
router.get('/download-job/:jobId', async (req, res) => {
  const job = youtubeDownload.getJobInternal(req.params.jobId)
  if (!job || job.status !== 'done') {
    return res.status(404).send('Fichier expiré ou non disponible. Veuillez relancer le téléchargement.')
  }

  if (typeof req.setTimeout === 'function') req.setTimeout(0)
  if (typeof res.setTimeout === 'function') res.setTimeout(0)

  const safeFilename = youtubeDownload.sanitizeFilename(req.query.name || job.filename, job.ext)

  try {
    // Redirection 302 directe vers le serveur de fichier final (savenow.to / Cobalt) qui fournit déjà
    // Content-Disposition: attachment — évite toute coupure cPanel/Passenger/Node sur les vidéos longues (2h+).
    if (job.mode === 'proxy' && job.directRedirect && job.proxyUrl) {
      res.setHeader('Cache-Control', 'private, no-store')
      return res.redirect(302, job.proxyUrl)
    }

    if (job.mode === 'proxy' && job.proxyUrl) {
      await youtubeDownload.streamProxyRanged(
        job.proxyUrl,
        job.proxyUa,
        job.fileSize,
        req,
        res,
        job.mimeType,
        safeFilename,
        { simple: !!job.proxySimple, proxyUrl: job.proxyUrlProxy || '' }
      )
      return
    }

    if (job.mode === 'file' && job.filePath && fs.existsSync(job.filePath)) {
      const stat = fs.statSync(job.filePath)
      const total = stat.size

      res.setHeader('Content-Type', job.mimeType || 'application/octet-stream')
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodeURIComponent(safeFilename)}`)
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Cache-Control', 'private, no-store')

      const rangeHdr = req.headers.range
      if (rangeHdr) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHdr)
        if (m) {
          const start = Math.min(total - 1, Number(m[1]))
          const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1
          res.status(206)
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`)
          res.setHeader('Content-Length', String(end - start + 1))
          const stream = fs.createReadStream(job.filePath, { start, end })
          req.on('close', () => { try { stream.destroy() } catch (_) {} })
          stream.pipe(res)
          return
        }
      }

      res.setHeader('Content-Length', String(total))
      const stream = fs.createReadStream(job.filePath)
      req.on('close', () => { try { stream.destroy() } catch (_) {} })
      stream.pipe(res)
      return
    }

    return res.status(404).send('Fichier temporaire introuvable. Veuillez relancer le téléchargement.')
  } catch (err) {
    console.error('[youtube] download-job stream error:', err.message)
    if (!res.headersSent) res.status(502).send('Erreur lors de la transmission du fichier.')
  }
})

// GET /api/youtube/download/:videoId — Téléchargement direct (prépare la tâche puis redirige vers /download-job/:id)
router.get('/download/:videoId', protectOptional, async (req, res) => {
  const videoId = req.params.videoId
  if (!VIDEO_ID_RE.test(videoId)) return res.status(400).json({ message: 'Identifiant vidéo invalide.' })
  try {
    const cfg = await youtube.resolveConfig()
    if (cfg.downloadEnabled === false) return res.status(403).json({ message: 'Le téléchargement des vidéos est désactivé.' })
  } catch (_) {}
  const rateKey = req.user?._id || req.ip || 'anon'
  if (downloadRateLimited(rateKey)) return res.status(429).json({ message: 'Trop de téléchargements. Réessayez dans un instant.' })

  try {
    const job = youtubeDownload.startDownloadJob(videoId, req.query.format, req.query.quality)
    const maxWaitMs = 240000 // jusqu'à 4 min pour les vidéos longues
    const start = Date.now()

    while (Date.now() - start < maxWaitMs) {
      const st = youtubeDownload.getJobStatus(job.id)
      if (!st) break
      if (st.status === 'done' && st.downloadUrl) {
        return res.redirect(302, st.downloadUrl)
      }
      if (st.status === 'error') {
        return res.status(500).json({ success: false, message: st.error || 'Téléchargement impossible pour cette vidéo.' })
      }
      await new Promise((r) => setTimeout(r, 600))
    }

    return res.status(504).json({
      success: false,
      message: 'La préparation prend plus de temps que prévu. Utilisez la fenêtre de téléchargement KATDTUBE.',
    })
  } catch (err) {
    console.error('[youtube] direct download failed:', err.message)
    if (!res.headersSent) {
      res.status(err.status || 500).json({ success: false, message: err.message || 'Téléchargement direct impossible pour cette vidéo.' })
    }
  }
})

// GET /api/youtube/download-file — Compatibilité ascendante avec les anciens clients en cache
router.get('/download-file', async (req, res) => {
  const fileUrl = String(req.query.url || '').trim()
  const rawName = String(req.query.name || '').trim()
  if (!fileUrl) return res.status(400).send('URL de fichier manquante')

  const m = fileUrl.match(/\/api\/youtube\/download-job\/([a-f0-9]{16,64})/i)
  if (m) {
    const target = `/api/youtube/download-job/${m[1]}${rawName ? `?name=${encodeURIComponent(rawName)}` : ''}`
    return res.redirect(302, target)
  }
  return res.status(410).send('Lien de téléchargement expiré. Veuillez rafraîchir la page et relancer le téléchargement.')
})

// ───────────────────────── FAVORIS ─────────────────────────
router.get('/favorites', protect, async (req, res) => {
  try {
    const rows = await YouTubeFavorite.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(200)
    res.json({ success: true, data: rows })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

router.post('/favorites', protect, async (req, res) => {
  try {
    const { videoId, title, thumbnail, channelTitle } = req.body
    if (!VIDEO_ID_RE.test(String(videoId || ''))) return res.status(400).json({ message: 'Identifiant vidéo invalide.' })
    const doc = await YouTubeFavorite.findOneAndUpdate(
      { user: req.user._id, youtubeVideoId: videoId },
      { $set: { title: title || '', thumbnail: thumbnail || '', channelTitle: channelTitle || '' } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    )
    res.status(201).json({ success: true, data: doc })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

router.delete('/favorites/:videoId', protect, async (req, res) => {
  try {
    await YouTubeFavorite.deleteOne({ user: req.user._id, youtubeVideoId: req.params.videoId })
    res.json({ success: true })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// ───────────────────────── HISTORIQUE ─────────────────────────
router.get('/history', protect, async (req, res) => {
  try {
    const rows = await YouTubeHistory.find({ user: req.user._id }).sort({ watchedAt: -1 }).limit(HISTORY_CAP)
    res.json({ success: true, data: rows })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

router.post('/history', protect, async (req, res) => {
  try {
    const { videoId, title, thumbnail, channelTitle } = req.body
    if (!VIDEO_ID_RE.test(String(videoId || ''))) return res.status(400).json({ message: 'Identifiant vidéo invalide.' })
    await YouTubeHistory.findOneAndUpdate(
      { user: req.user._id, youtubeVideoId: videoId },
      { $set: { title: title || '', thumbnail: thumbnail || '', channelTitle: channelTitle || '', watchedAt: new Date() } },
      { upsert: true, setDefaultsOnInsert: true }
    )
    // Purge best-effort au-delà de la limite (garde les HISTORY_CAP plus récentes).
    const extra = await YouTubeHistory.find({ user: req.user._id }).sort({ watchedAt: -1 }).skip(HISTORY_CAP).select('_id')
    if (extra.length) await YouTubeHistory.deleteMany({ _id: { $in: extra.map((e) => e._id) } })
    res.status(201).json({ success: true })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

router.delete('/history', protect, async (req, res) => {
  try {
    await YouTubeHistory.deleteMany({ user: req.user._id })
    res.json({ success: true })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// ───────────────────────── PARTAGE DANS LE FIL KATD ─────────────────────────
// Crée une publication SchoolPost de type 'youtube' (lecteur intégré dans le feed).
// On ne télécharge JAMAIS la vidéo : uniquement les métadonnées + l'identifiant.
router.post('/share', protect, async (req, res) => {
  try {
    const { videoId, title, thumbnail, channelTitle, caption } = req.body
    if (!VIDEO_ID_RE.test(String(videoId || ''))) return res.status(400).json({ message: 'Identifiant vidéo invalide.' })
    const post = await SchoolPost.create({
      school: req.user.school?._id || req.user.school || null,
      author: req.user._id,
      content: caption || title || 'Vidéo YouTube',
      title: title || '',
      type: 'youtube',
      youtubeVideoId: videoId,
      channelTitle: channelTitle || '',
      thumbnail: thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
      isPublic: true,
      isPlatform: req.user.role === 'super_admin',
    })
    const populated = await post.populate('author', 'name avatar')
    res.status(201).json({ success: true, data: populated })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

module.exports = router
