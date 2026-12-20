// services/youtubeDownloadService.js — Moteur de téléchargement KATDTUBE autonome (sans service tiers payant).
// Combine extraction multi-client Innertube (IOS → ANDROID → TV → WEB → ANDROID_VR),
// assemblage MP4 HD sans ré-encodage (ffmpeg -c copy + faststart) et conversion MP3,
// avec repli optionnel yt-dlp si présent sur le serveur.
const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const os = require('os')
const crypto = require('crypto')
const vm = require('vm')
const { spawn, execFile } = require('child_process')
const { Readable } = require('stream')
const { Innertube, Platform } = require('youtubei.js')

// ── Évaluateur JS sandboxé requis par youtubei.js v18 pour déchiffrer n/sig ──
if (Platform && Platform.shim) {
  Platform.shim.eval = async (data, _env) => {
    const code = `(function(){\n${data.output}\n})()`
    return vm.runInNewContext(
      code,
      { URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, console },
      { timeout: 4000 }
    )
  }
}

// ── Résolution binaire FFmpeg (ffmpeg-static prioritaire, repli ffmpeg système) ──
let cachedFfmpegPath = null
function resolveFfmpegPath() {
  if (cachedFfmpegPath) return cachedFfmpegPath
  try {
    const p = require('ffmpeg-static')
    if (p && fs.existsSync(p)) {
      cachedFfmpegPath = p
      return p
    }
  } catch (_) {}
  cachedFfmpegPath = 'ffmpeg'
  return cachedFfmpegPath
}

// ── Dossier temporaire + nettoyage automatique (protège le disque VPS) ──
const TMP_DIR = path.join(os.tmpdir(), 'katdtube-downloads')
const JOB_TTL_MS = 10 * 60 * 1000 // 10 min après fin du job
const MAX_CONCURRENT_JOBS = 4
const MAX_DOWNLOAD_BYTES = 280 * 1024 * 1024 // 280 Mo max par téléchargement
const MAX_TMP_DIR_BYTES = 600 * 1024 * 1024 // 600 Mo max au total dans /tmp

try {
  fs.mkdirSync(TMP_DIR, { recursive: true })
  // Purge des anciens fichiers orphelins au démarrage du serveur
  for (const name of fs.readdirSync(TMP_DIR)) {
    try { fs.unlinkSync(path.join(TMP_DIR, name)) } catch (_) {}
  }
} catch (_) {}

// ── Clients Innertube mis en cache ──
const CLIENT_UA = {
  IOS: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  ANDROID: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
  ANDROID_VR: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  TV: 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version',
  WEB: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}

const innertubeCache = new Map()
async function getClient(clientType) {
  const existing = innertubeCache.get(clientType)
  if (existing && Date.now() - existing.ts < 30 * 60 * 1000) return existing.yt
  // IOS et ANDROID (itag 18) renvoient des URLs directes sans avoir besoin de télécharger base.js.
  const needsPlayer = clientType === 'WEB' || clientType === 'TV'
  const yt = await Innertube.create({
    client_type: clientType,
    retrieve_player: needsPlayer,
    generate_session_locally: true,
  })
  innertubeCache.set(clientType, { yt, ts: Date.now() })
  return yt
}

// ── Normalisation des formats ──
function normalizeDownloadFormat(format, quality) {
  const f = String(format || '').toLowerCase().trim()
  const q = String(quality || '').toLowerCase().trim()
  if (f === 'm4a' || q === 'm4a') return { fmt: 'm4a', isAudio: true, ext: 'm4a', bitrate: '128k', height: 0 }
  if (f.includes('mp3') || f === 'music' || f === 'audio') {
    const br = q.includes('320') ? '320k' : '192k'
    return { fmt: 'mp3', isAudio: true, ext: 'mp3', bitrate: br, height: 0 }
  }
  if (f === '360' || q === '360p' || q === '360') return { fmt: '360', isAudio: false, ext: 'mp4', bitrate: '', height: 360 }
  if (f === '480' || q === '480p' || q === '480') return { fmt: '480', isAudio: false, ext: 'mp4', bitrate: '', height: 480 }
  if (f === '1080' || q === '1080p' || q === '1080') return { fmt: '1080', isAudio: false, ext: 'mp4', bitrate: '', height: 1080 }
  return { fmt: '720', isAudio: false, ext: 'mp4', bitrate: '', height: 720 }
}

function sanitizeFilename(raw, ext) {
  const clean = String(raw || 'katdtube-media')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s.-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 85) || 'katdtube-media'
  const lower = clean.toLowerCase()
  return lower.endsWith('.' + ext) ? clean : `${clean}.${ext}`
}

// Vérifie qu'une URL googlevideo répond bien en 200/206 (et non 403)
async function probeStreamUrl(url, ua) {
  if (!url) return false
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': ua || CLIENT_UA.IOS,
        Range: 'bytes=0-1023',
      },
      signal: AbortSignal.timeout(7000),
    })
    try { await res.body?.cancel() } catch (_) {}
    return res.status === 200 || res.status === 206
  } catch (_) {
    return false
  }
}

async function resolveFormatUrl(fmt, player) {
  if (!fmt) return ''
  if (fmt.url) return fmt.url
  if (player && typeof fmt.decipher === 'function') {
    try {
      const u = await fmt.decipher(player)
      if (u && typeof u === 'string' && u.startsWith('http')) return u
    } catch (_) {}
  }
  return ''
}

// Sélectionne la meilleure piste audio originale (évite les doublages automatiques)
function pickBestAudio(adaptiveFormats, preferSmall = false) {
  const audios = (adaptiveFormats || []).filter((f) => {
    const m = String(f.mime_type || '').toLowerCase()
    return m.startsWith('audio/mp4') || m.startsWith('audio/webm')
  })
  if (!audios.length) return null

  const isOriginal = (f) => {
    const t = f.audio_track
    if (!t) return 2 // pas de piste multilingue -> piste unique originale
    if (t.audio_is_default) return 3
    if (/original/i.test(String(t.display_name || ''))) return 3
    return 0
  }

  const isMp4 = (f) => String(f.mime_type || '').toLowerCase().startsWith('audio/mp4') ? 1 : 0

  audios.sort((a, b) => {
    const origDiff = isOriginal(b) - isOriginal(a)
    if (origDiff !== 0) return origDiff
    const mp4Diff = isMp4(b) - isMp4(a)
    if (mp4Diff !== 0) return mp4Diff
    const brA = Number(a.bitrate) || 0
    const brB = Number(b.bitrate) || 0
    return preferSmall ? brA - brB : brB - brA
  })
  return audios[0]
}

// Sélectionne la meilleure piste vidéo MP4 H.264 <= targetHeight (avec repli si taille trop lourde)
function pickBestVideo(adaptiveFormats, targetHeight, maxBytes = MAX_DOWNLOAD_BYTES) {
  const allVids = (adaptiveFormats || []).filter((f) => {
    const m = String(f.mime_type || '').toLowerCase()
    return m.startsWith('video/mp4') || m.startsWith('video/webm')
  })
  if (!allVids.length) return null

  const parseH = (f) => {
    if (Number(f.height) > 0) return Number(f.height)
    const m = String(f.quality_label || '').match(/(\d{3,4})p/)
    return m ? Number(m[1]) : 0
  }
  const isAvc1 = (f) => String(f.mime_type || '').toLowerCase().includes('avc1')
  const isMp4 = (f) => String(f.mime_type || '').toLowerCase().startsWith('video/mp4')
  const sizeOf = (f) => Number(f.content_length) || 0

  // Priorité : MP4 avc1 <= targetHeight et <= maxBytes
  const filterPool = (pool) => {
    const withinBudget = pool.filter((f) => sizeOf(f) === 0 || sizeOf(f) <= maxBytes)
    const active = withinBudget.length ? withinBudget : pool
    const leTarget = active.filter((f) => parseH(f) > 0 && parseH(f) <= targetHeight)
    if (leTarget.length) {
      leTarget.sort((a, b) => {
        const hDiff = parseH(b) - parseH(a)
        if (hDiff !== 0) return hDiff
        // Pour même hauteur, préfère 30fps (plus léger & compatible) sinon plus petit bitrate raisonnable
        return (Number(a.fps) || 30) - (Number(b.fps) || 30)
      })
      return leTarget[0]
    }
    // Sinon plus proche au-dessus (la plus petite hauteur disponible)
    active.sort((a, b) => parseH(a) - parseH(b))
    return active[0]
  }

  const avc1Pool = allVids.filter((f) => isMp4(f) && isAvc1(f))
  if (avc1Pool.length) return filterPool(avc1Pool)
  const mp4Pool = allVids.filter(isMp4)
  if (mp4Pool.length) return filterPool(mp4Pool)
  return filterPool(allVids)
}

// Extrait des flux vérifiés en testant plusieurs clients Innertube
async function extractVerifiedStreams(videoId, spec) {
  // Pour 360p, ANDROID a souvent un flux progressif itag 18 (audio+vidéo direct, 0 muxing).
  // Pour tout le reste (m4a, mp3, 480, 720, 1080), IOS fournit directement des URLs non chiffrées.
  const clientOrder = spec.fmt === '360'
    ? ['ANDROID', 'IOS', 'TV', 'WEB', 'ANDROID_VR']
    : ['IOS', 'ANDROID', 'TV', 'WEB', 'ANDROID_VR']

  let lastErr = 'Aucun flux exploitable trouvé pour cette vidéo.'

  for (const clientType of clientOrder) {
    try {
      const yt = await getClient(clientType)
      const info = await yt.getBasicInfo(videoId, { client: clientType })
      const playStatus = info?.playability_status?.status
      if (playStatus && playStatus !== 'OK') {
        lastErr = info?.playability_status?.reason || `Vidéo indisponible (${playStatus})`
        continue
      }
      const sd = info?.streaming_data
      if (!sd) continue

      const title = info?.basic_info?.title || videoId
      const durationSec = Number(info?.basic_info?.duration) || 0
      const ua = CLIENT_UA[clientType] || CLIENT_UA.IOS
      const player = yt.session?.player || null

      // ── CAS 1 : AUDIO (M4A ou MP3) ──
      if (spec.isAudio) {
        const audioFmt = pickBestAudio(sd.adaptive_formats, false)
        const audioUrl = await resolveFormatUrl(audioFmt, player)
        if (audioUrl && await probeStreamUrl(audioUrl, ua)) {
          return {
            mode: spec.fmt === 'm4a' && String(audioFmt.mime_type || '').includes('audio/mp4') ? 'direct' : 'audio_convert',
            clientType,
            ua,
            title,
            durationSec,
            audioUrl,
            audioLength: Number(audioFmt.content_length) || 0,
            audioMime: (audioFmt.mime_type || 'audio/mp4').split(';')[0],
          }
        }
        continue
      }

      // ── CAS 2 : VIDÉO 360p PROGRESSIF DIRECT (itag 18) ──
      if (spec.fmt === '360' && Array.isArray(sd.formats) && sd.formats.length > 0) {
        const prog = sd.formats.find((f) => String(f.mime_type || '').startsWith('video/mp4')) || sd.formats[0]
        const progUrl = await resolveFormatUrl(prog, player)
        if (progUrl && await probeStreamUrl(progUrl, ua)) {
          return {
            mode: 'direct',
            clientType,
            ua,
            title,
            durationSec,
            directUrl: progUrl,
            directLength: Number(prog.content_length) || 0,
            directMime: 'video/mp4',
          }
        }
      }

      // ── CAS 3 : VIDÉO ADAPTIVE + AUDIO ADAPTIF (MUXING FFMPEG) ──
      const audioFmt = pickBestAudio(sd.adaptive_formats, false)
      const audioSize = Number(audioFmt?.content_length) || 0
      const videoBudget = Math.max(30 * 1024 * 1024, MAX_DOWNLOAD_BYTES - audioSize)
      const videoFmt = pickBestVideo(sd.adaptive_formats, spec.height, videoBudget)

      const [videoUrl, audioUrl] = await Promise.all([
        resolveFormatUrl(videoFmt, player),
        resolveFormatUrl(audioFmt, player),
      ])

      if (videoUrl && audioUrl) {
        const [vOk, aOk] = await Promise.all([
          probeStreamUrl(videoUrl, ua),
          probeStreamUrl(audioUrl, ua),
        ])
        if (vOk && aOk) {
          const totalBytes = (Number(videoFmt.content_length) || 0) + audioSize
          if (totalBytes > MAX_DOWNLOAD_BYTES) {
            // Repli sur audio plus léger (itag 139) + vidéo plus légère
            const smallAudio = pickBestAudio(sd.adaptive_formats, true)
            const smallVid = pickBestVideo(sd.adaptive_formats, 360, MAX_DOWNLOAD_BYTES)
            const [svUrl, saUrl] = await Promise.all([
              resolveFormatUrl(smallVid, player),
              resolveFormatUrl(smallAudio, player),
            ])
            const smallTotal = (Number(smallVid?.content_length) || 0) + (Number(smallAudio?.content_length) || 0)
            if (svUrl && saUrl && smallTotal <= MAX_DOWNLOAD_BYTES && await probeStreamUrl(svUrl, ua)) {
              return {
                mode: 'mux',
                clientType,
                ua,
                title,
                durationSec,
                videoUrl: svUrl,
                videoLength: Number(smallVid.content_length) || 0,
                videoMime: (smallVid.mime_type || 'video/mp4').split(';')[0],
                audioUrl: saUrl,
                audioLength: Number(smallAudio.content_length) || 0,
                audioMime: (smallAudio.mime_type || 'audio/mp4').split(';')[0],
                resolvedQuality: smallVid.quality_label || '360p',
              }
            }
            throw new Error('Cette vidéo est trop volumineuse (> 280 Mo) dans ce format. Choisissez 360p ou un format Audio (M4A/MP3).')
          }

          return {
            mode: 'mux',
            clientType,
            ua,
            title,
            durationSec,
            videoUrl,
            videoLength: Number(videoFmt.content_length) || 0,
            videoMime: (videoFmt.mime_type || 'video/mp4').split(';')[0],
            audioUrl,
            audioLength: audioSize,
            audioMime: (audioFmt.mime_type || 'audio/mp4').split(';')[0],
            resolvedQuality: videoFmt.quality_label || `${spec.height}p`,
          }
        }
      }

      // Dernier repli sur ce client : flux progressif (itag 18) même si l'utilisateur voulait 480/720
      if (Array.isArray(sd.formats) && sd.formats.length > 0) {
        const prog = sd.formats.find((f) => String(f.mime_type || '').startsWith('video/mp4')) || sd.formats[0]
        const progUrl = await resolveFormatUrl(prog, player)
        if (progUrl && await probeStreamUrl(progUrl, ua)) {
          return {
            mode: 'direct',
            clientType,
            ua,
            title,
            durationSec,
            directUrl: progUrl,
            directLength: Number(prog.content_length) || 0,
            directMime: 'video/mp4',
          }
        }
      }
    } catch (err) {
      if (err.message && err.message.includes('trop volumineuse')) throw err
      lastErr = err.message || lastErr
    }
  }

  throw new Error(lastErr)
}

// Télécharge une URL googlevideo en tranches HTTP Range (contourne le bridage 1x temps réel)
// tout en gardant une empreinte mémoire faible (écriture directe à l'offset dans le fichier).
const CHUNK_SIZE = 2 * 1024 * 1024 // 2 Mo par tranche
const CHUNK_CONCURRENCY = 3

async function fetchRangeChunk(url, start, end, ua, retries = 2) {
  let lastErr = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': ua || CLIENT_UA.IOS,
          Range: `bytes=${start}-${end}`,
        },
        signal: AbortSignal.timeout(30000),
      })
      if (res.status !== 200 && res.status !== 206) {
        throw new Error(`HTTP ${res.status}`)
      }
      const ab = await res.arrayBuffer()
      return Buffer.from(ab)
    } catch (err) {
      lastErr = err
      if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)))
    }
  }
  throw lastErr || new Error('Échec de téléchargement d\'une tranche')
}

async function resolveRemoteLength(url, ua, expectedLength = 0) {
  if (expectedLength > 0) return expectedLength
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': ua || CLIENT_UA.IOS, Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(8000),
    })
    try { await res.body?.cancel() } catch (_) {}
    const cr = res.headers.get('content-range') || ''
    const m = cr.match(/\/(\d+)$/)
    if (m) return Number(m[1]) || 0
    return Number(res.headers.get('content-length')) || 0
  } catch (_) {
    return 0
  }
}

async function downloadToFile(url, destPath, ua, onBytes, expectedLength = 0) {
  const total = await resolveRemoteLength(url, ua, expectedLength)

  // Si la taille totale est connue, on télécharge par tranches Range de 2 Mo (ultra-rapide, 0 bridage 1x)
  if (total > 0) {
    if (total > MAX_DOWNLOAD_BYTES + 20 * 1024 * 1024) {
      throw new Error('Taille maximale dépassée')
    }
    const ranges = []
    for (let start = 0; start < total; start += CHUNK_SIZE) {
      ranges.push({ start, end: Math.min(total - 1, start + CHUNK_SIZE - 1) })
    }

    const fh = await fsp.open(destPath, 'w')
    let received = 0
    let cursor = 0

    try {
      const workers = Array.from({ length: Math.min(CHUNK_CONCURRENCY, ranges.length) }, async () => {
        while (true) {
          const idx = cursor++
          if (idx >= ranges.length) break
          const { start, end } = ranges[idx]
          const buf = await fetchRangeChunk(url, start, end, ua)
          await fh.write(buf, 0, buf.length, start)
          received += buf.length
          if (onBytes) onBytes(received, total)
        }
      })
      await Promise.all(workers)
      return received
    } finally {
      await fh.close().catch(() => {})
    }
  }

  // Repli streaming simple si le serveur ne fournit pas Content-Length
  const res = await fetch(url, {
    headers: { 'User-Agent': ua || CLIENT_UA.IOS },
    signal: AbortSignal.timeout(180000),
  })
  if (!res.ok || !res.body) {
    throw new Error(`Échec téléchargement du flux source (HTTP ${res.status})`)
  }
  const fallbackTotal = Number(res.headers.get('content-length')) || 0
  let received = 0

  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destPath)
    const src = Readable.fromWeb(res.body)

    src.on('data', (chunk) => {
      received += chunk.length
      if (received > MAX_DOWNLOAD_BYTES + 20 * 1024 * 1024) {
        src.destroy(new Error('Taille maximale dépassée'))
        return
      }
      if (onBytes) onBytes(received, fallbackTotal)
    })
    src.on('error', (err) => {
      out.destroy()
      reject(err)
    })
    out.on('error', reject)
    out.on('finish', resolve)
    src.pipe(out)
  })
  return received
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const bin = resolveFfmpegPath()
    const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    proc.stderr.on('data', (d) => {
      stderr = (stderr + d.toString()).slice(-1200)
    })
    proc.on('error', (err) => reject(new Error(`FFmpeg introuvable ou indisponible: ${err.message}`)))
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`FFmpeg a échoué (code ${code}): ${stderr.split('\n').slice(-3).join(' ')}`))
    })
  })
}

// Repli optionnel yt-dlp si installé sur le VPS (Linux) et qu'Innertube échoue (ex: blocage IP datacenter)
let ytdlpAvailable = null
function checkYtDlp() {
  if (ytdlpAvailable !== null) return Promise.resolve(ytdlpAvailable)
  return new Promise((resolve) => {
    execFile('yt-dlp', ['--version'], { timeout: 3000 }, (err) => {
      ytdlpAvailable = !err
      resolve(ytdlpAvailable)
    })
  })
}

async function runYtDlpFallback(videoId, spec, outFile, onProgress) {
  const hasYtDlp = await checkYtDlp()
  if (!hasYtDlp) return false
  const ffmpegPath = resolveFfmpegPath()
  const url = `https://www.youtube.com/watch?v=${videoId}`
  const args = ['--no-playlist', '--no-warnings', '--ffmpeg-location', ffmpegPath]
  if (process.env.YOUTUBE_COOKIES_PATH && fs.existsSync(process.env.YOUTUBE_COOKIES_PATH)) {
    args.push('--cookies', process.env.YOUTUBE_COOKIES_PATH)
  }
  if (spec.isAudio) {
    args.push(
      '-f', 'bestaudio/best',
      '-x',
      '--audio-format', spec.ext,
      '--audio-quality', spec.bitrate === '320k' ? '0' : '2',
      '-o', outFile,
      url
    )
  } else {
    args.push(
      '-f', `bestvideo[height<=${spec.height}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${spec.height}][ext=mp4]/best`,
      '--merge-output-format', 'mp4',
      '-o', outFile,
      url
    )
  }
  if (onProgress) onProgress(450, 'Extraction via moteur de secours…')
  await new Promise((resolve, reject) => {
    const proc = spawn('yt-dlp', args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let errText = ''
    proc.stderr.on('data', (d) => { errText = (errText + d.toString()).slice(-600) })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outFile)) resolve()
      else reject(new Error(errText || `yt-dlp exit ${code}`))
    })
  })
  return true
}

// ── Gestionnaire de tâches (Jobs) en mémoire ──
const jobs = new Map()

function cleanupJobFiles(job) {
  if (!job) return
  for (const p of (job.tempFiles || [])) {
    try { if (p && fs.existsSync(p)) fs.unlinkSync(p) } catch (_) {}
  }
  job.tempFiles = []
}

// Nettoyage périodique des jobs expirés + contrôle de quota disque /tmp
setInterval(() => {
  const now = Date.now()
  let totalBytes = 0
  const finishedJobs = []

  for (const [id, job] of jobs.entries()) {
    const expired = (job.status === 'done' || job.status === 'error') && (now - (job.finishedAt || job.createdAt) > JOB_TTL_MS)
    const stuck = job.status === 'running' && (now - job.createdAt > 5 * 60 * 1000)
    if (expired || stuck) {
      cleanupJobFiles(job)
      jobs.delete(id)
    } else if (job.filePath) {
      totalBytes += job.fileSize || 0
      finishedJobs.push(job)
    }
  }

  // Si l'espace disque temporaire dépasse MAX_TMP_DIR_BYTES, supprimer les plus anciens
  if (totalBytes > MAX_TMP_DIR_BYTES) {
    finishedJobs.sort((a, b) => a.createdAt - b.createdAt)
    for (const job of finishedJobs) {
      if (totalBytes <= MAX_TMP_DIR_BYTES * 0.7) break
      totalBytes -= job.fileSize || 0
      cleanupJobFiles(job)
      jobs.delete(job.id)
    }
  }
}, 2 * 60 * 1000).unref()

function activeRunningCount() {
  let n = 0
  for (const j of jobs.values()) if (j.status === 'running') n++
  return n
}

async function processJob(job, videoId, spec) {
  const setProg = (p, text) => {
    job.progress = Math.max(job.progress, Math.min(999, Math.round(p)))
    if (text) job.text = text
  }

  try {
    setProg(120, 'Analyse de la vidéo et recherche des flux…')
    let extracted = null
    try {
      extracted = await extractVerifiedStreams(videoId, spec)
    } catch (extractErr) {
      // Tentative de repli yt-dlp si disponible sur le serveur
      const outPath = path.join(TMP_DIR, `${job.id}.${spec.ext}`)
      job.tempFiles.push(outPath)
      const usedYtDlp = await runYtDlpFallback(videoId, spec, outPath, setProg).catch(() => false)
      if (usedYtDlp && fs.existsSync(outPath)) {
        const stat = await fsp.stat(outPath)
        job.filename = sanitizeFilename(job.title || videoId, spec.ext)
        job.mimeType = spec.ext === 'mp3' ? 'audio/mpeg' : spec.ext === 'm4a' ? 'audio/mp4' : 'video/mp4'
        job.filePath = outPath
        job.fileSize = stat.size
        job.mode = 'file'
        job.progress = 1000
        job.status = 'done'
        job.text = 'Fichier prêt ! Téléchargement en cours…'
        job.finishedAt = Date.now()
        return
      }
      throw extractErr
    }

    if (extracted.title) job.title = extracted.title
    job.filename = sanitizeFilename(job.title || videoId, spec.ext)

    // ── MODE DIRECT (proxy streaming instantané : M4A ou 360p progressif) ──
    if (extracted.mode === 'direct') {
      job.mode = 'proxy'
      job.proxyUrl = extracted.directUrl || extracted.audioUrl
      job.proxyUa = extracted.ua
      job.fileSize = extracted.directLength || extracted.audioLength || 0
      job.mimeType = extracted.directMime || extracted.audioMime || (spec.isAudio ? 'audio/mp4' : 'video/mp4')
      job.progress = 1000
      job.status = 'done'
      job.text = 'Flux prêt ! Lancement du téléchargement…'
      job.finishedAt = Date.now()
      return
    }

    // ── MODE CONVERSION AUDIO MP3 ──
    if (extracted.mode === 'audio_convert') {
      const inAud = path.join(TMP_DIR, `${job.id}_aud.m4a`)
      const outAud = path.join(TMP_DIR, `${job.id}.${spec.ext}`)
      job.tempFiles.push(inAud, outAud)

      setProg(220, 'Téléchargement de la piste audio…')
      await downloadToFile(
        extracted.audioUrl,
        inAud,
        extracted.ua,
        (rec, tot) => {
          if (tot > 0) setProg(220 + (rec / tot) * 430, `Téléchargement audio (${Math.round((rec / tot) * 100)}%)…`)
        },
        extracted.audioLength
      )

      setProg(680, `Conversion en ${spec.ext.toUpperCase()} (${spec.bitrate})…`)
      const ffArgs = spec.ext === 'mp3'
        ? ['-y', '-i', inAud, '-vn', '-c:a', 'libmp3lame', '-b:a', spec.bitrate || '192k', outAud]
        : ['-y', '-i', inAud, '-vn', '-c:a', 'copy', outAud]
      await runFfmpeg(ffArgs)

      // Supprime le fichier intermédiaire immédiatement
      try { fs.unlinkSync(inAud) } catch (_) {}
      job.tempFiles = [outAud]

      const stat = await fsp.stat(outAud)
      job.mode = 'file'
      job.filePath = outAud
      job.fileSize = stat.size
      job.mimeType = spec.ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4'
      job.progress = 1000
      job.status = 'done'
      job.text = 'Fichier audio prêt ! Téléchargement en cours…'
      job.finishedAt = Date.now()
      return
    }

    // ── MODE MUXING VIDÉO + AUDIO (480p / 720p / 1080p / 360p adaptatif) ──
    const vExt = extracted.videoMime.includes('webm') ? 'webm' : 'mp4'
    const aExt = extracted.audioMime.includes('webm') ? 'webm' : 'm4a'
    const inVid = path.join(TMP_DIR, `${job.id}_vid.${vExt}`)
    const inAud = path.join(TMP_DIR, `${job.id}_aud.${aExt}`)
    const outVid = path.join(TMP_DIR, `${job.id}.mp4`)
    job.tempFiles.push(inVid, inAud, outVid)

    setProg(180, `Téléchargement vidéo ${extracted.resolvedQuality || spec.fmt + 'p'} + audio…`)
    let vRec = 0, aRec = 0
    const totalExpected = (extracted.videoLength || 0) + (extracted.audioLength || 0)
    const updateMuxProgress = () => {
      if (totalExpected > 0) {
        const ratio = Math.min(1, (vRec + aRec) / totalExpected)
        setProg(180 + ratio * 640, `Téléchargement des flux (${Math.round(ratio * 100)}%)…`)
      }
    }

    await Promise.all([
      downloadToFile(extracted.videoUrl, inVid, extracted.ua, (r) => { vRec = r; updateMuxProgress() }, extracted.videoLength),
      downloadToFile(extracted.audioUrl, inAud, extracted.ua, (r) => { aRec = r; updateMuxProgress() }, extracted.audioLength),
    ])

    setProg(850, 'Assemblage vidéo + audio (MP4 HD)…')
    const canCopyVideo = vExt === 'mp4'
    const canCopyAudio = aExt === 'm4a'
    const ffArgs = [
      '-y',
      '-i', inVid,
      '-i', inAud,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', canCopyVideo ? 'copy' : 'libx264',
      '-c:a', canCopyAudio ? 'copy' : 'aac',
      '-movflags', '+faststart',
      '-shortest',
      outVid,
    ]
    await runFfmpeg(ffArgs)

    // Supprime les flux bruts intermédiaires immédiatement
    try { fs.unlinkSync(inVid) } catch (_) {}
    try { fs.unlinkSync(inAud) } catch (_) {}
    job.tempFiles = [outVid]

    const stat = await fsp.stat(outVid)
    job.mode = 'file'
    job.filePath = outVid
    job.fileSize = stat.size
    job.mimeType = 'video/mp4'
    job.progress = 1000
    job.status = 'done'
    job.text = 'Vidéo prête ! Téléchargement en cours…'
    job.finishedAt = Date.now()
  } catch (err) {
    console.error(`[katdtube-dl] job=${job.id} video=${videoId} fmt=${spec.fmt} failed:`, err.message)
    cleanupJobFiles(job)
    job.status = 'error'
    job.error = err.message || 'Impossible de préparer le téléchargement de cette vidéo.'
    job.text = job.error
    job.finishedAt = Date.now()
  }
}

function startDownloadJob(videoId, format, quality, initialTitle = '') {
  if (activeRunningCount() >= MAX_CONCURRENT_JOBS) {
    const err = new Error('Le serveur traite déjà plusieurs téléchargements simultanés. Réessayez dans quelques secondes.')
    err.status = 429
    throw err
  }
  const spec = normalizeDownloadFormat(format, quality)
  const id = crypto.randomBytes(12).toString('hex')
  const job = {
    id,
    videoId,
    format: spec.fmt,
    ext: spec.ext,
    title: initialTitle || '',
    filename: sanitizeFilename(initialTitle || videoId, spec.ext),
    status: 'running', // running | done | error
    progress: 80, // échelle 0..1000 (compatible avec le frontend existant)
    text: 'Initialisation du moteur de téléchargement…',
    error: '',
    mode: null, // 'file' | 'proxy'
    filePath: null,
    fileSize: 0,
    mimeType: spec.isAudio ? (spec.ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4') : 'video/mp4',
    proxyUrl: null,
    proxyUa: null,
    tempFiles: [],
    createdAt: Date.now(),
    finishedAt: null,
  }
  jobs.set(id, job)
  // Exécution asynchrone immédiate (ne bloque pas POST /download/init)
  setImmediate(() => processJob(job, videoId, spec))
  return {
    id: job.id,
    jobId: job.id,
    progressUrl: `job:${job.id}`,
    title: job.title,
    format: job.format,
    ext: job.ext,
  }
}

function getJobStatus(jobId) {
  const cleanId = String(jobId || '').replace(/^job:/, '').trim()
  const job = jobs.get(cleanId)
  if (!job) return null
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    text: job.text,
    error: job.error || '',
    title: job.title || '',
    format: job.format,
    ext: job.ext,
    filename: job.filename,
    fileSize: job.fileSize || 0,
    downloadUrl: job.status === 'done' ? `/api/youtube/download-job/${job.id}` : null,
  }
}

function getJobInternal(jobId) {
  const cleanId = String(jobId || '').replace(/^job:/, '').trim()
  return jobs.get(cleanId) || null
}

// Streame une URL googlevideo directement vers la réponse HTTP Express par tranches Range de 2 Mo
// (évite le bridage 1x de YouTube sans écrire sur le disque).
async function streamProxyRanged(url, ua, expectedLength, req, res, mimeType, filename) {
  const total = await resolveRemoteLength(url, ua, expectedLength)
  const safeName = filename || 'katdtube-media'
  res.setHeader('Content-Type', mimeType || 'application/octet-stream')
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`)
  res.setHeader('Cache-Control', 'private, no-store')
  if (total > 0) res.setHeader('Accept-Ranges', 'bytes')

  // Support d'une requête Range ponctuelle du navigateur / gestionnaire de téléchargement
  const rangeHdr = req.headers.range
  let startOffset = 0
  let endOffset = total > 0 ? total - 1 : -1

  if (rangeHdr && total > 0) {
    const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHdr)
    if (m) {
      startOffset = Math.min(total - 1, Number(m[1]))
      endOffset = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1
      res.status(206)
      res.setHeader('Content-Range', `bytes ${startOffset}-${endOffset}/${total}`)
      res.setHeader('Content-Length', String(endOffset - startOffset + 1))
    }
  } else if (total > 0) {
    res.setHeader('Content-Length', String(total))
  }

  let aborted = false
  req.on('close', () => { aborted = true })

  if (total > 0) {
    let pos = startOffset
    while (pos <= endOffset && !aborted && !res.destroyed) {
      const chunkEnd = Math.min(endOffset, pos + CHUNK_SIZE - 1)
      const buf = await fetchRangeChunk(url, pos, chunkEnd, ua)
      if (aborted || res.destroyed) break
      const canContinue = res.write(buf)
      if (!canContinue) {
        await new Promise((resolve) => res.once('drain', resolve))
      }
      pos = chunkEnd + 1
    }
    if (!res.writableEnded) res.end()
    return
  }

  // Repli flux simple si taille inconnue
  const remoteRes = await fetch(url, {
    headers: { 'User-Agent': ua || CLIENT_UA.IOS },
    signal: AbortSignal.timeout(180000),
  })
  if (!remoteRes.ok || !remoteRes.body) throw new Error(`HTTP ${remoteRes.status}`)
  const cl = remoteRes.headers.get('content-length')
  if (cl) res.setHeader('Content-Length', cl)
  const src = Readable.fromWeb(remoteRes.body)
  req.on('close', () => { try { src.destroy() } catch (_) {} })
  src.on('error', () => { try { res.destroy() } catch (_) {} })
  src.pipe(res)
}

module.exports = {
  normalizeDownloadFormat,
  sanitizeFilename,
  startDownloadJob,
  getJobStatus,
  getJobInternal,
  streamProxyRanged,
  CLIENT_UA,
}
