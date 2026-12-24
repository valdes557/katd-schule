// services/youtubeDownloadService.js — Moteur de téléchargement KATDTUBE multi-couches (résilient VPS).
// Ordre de résolution automatique (configuré en direct via Administration > Plateforme > Clés API ou .env) :
//   1. Clé API video-download-api.com / loader.to (si configurée — rapide et 100 % insensible aux blocages IP VPS)
//   2. Instance Cobalt auto-hébergée (si COBALT_API_URL configurée)
//   3. Moteur autonome Innertube (youtubei.googleapis.com + youtubei.js avec cookie/proxy optionnels) + FFmpeg
//   4. Repli yt-dlp si présent sur le serveur
const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const os = require('os')
const crypto = require('crypto')
const vm = require('vm')
const { spawn, execFile } = require('child_process')
const { Readable } = require('stream')
const { Innertube, Platform } = require('youtubei.js')
const YoutubeConfig = require('../models/YoutubeConfig')
const { decrypt } = require('../utils/crypto')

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

// ── ProxyAgent (undici) optionnel pour contourner le blocage IP datacenter ──
let ProxyAgentClass = null
try { ProxyAgentClass = require('undici').ProxyAgent } catch (_) {}
const proxyAgentCache = new Map()
function getProxyDispatcher(proxyUrl) {
  if (!proxyUrl || !ProxyAgentClass) return undefined
  if (!proxyAgentCache.has(proxyUrl)) {
    try { proxyAgentCache.set(proxyUrl, new ProxyAgentClass(proxyUrl)) } catch (_) { return undefined }
  }
  return proxyAgentCache.get(proxyUrl)
}

function smartFetch(url, opts = {}, proxyUrl = '') {
  const dispatcher = getProxyDispatcher(proxyUrl)
  if (!dispatcher) return fetch(url, opts)
  return fetch(url, { ...opts, dispatcher })
}

// ── Résolution de configuration en direct (DB chiffrée prioritaire, repli .env) ──
let dlCfgCache = { ts: 0, data: null }
function invalidateConfigCache() {
  dlCfgCache = { ts: 0, data: null }
  innertubeCache.clear()
  visitorCache = { ts: 0, value: '' }
}

// Extrait automatiquement le Cookie YouTube même si l'admin colle une commande cURL complète (bash ou cmd)
// ou un fichier cookies.txt Netscape.
function extractCookieFromInput(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  // Dé-échappe les carets Windows cmd (^" ^& ^; etc.) si cURL (cmd)
  if (/^curl\s+/i.test(s)) {
    const unescaped = s.replace(/\^\r?\n/g, ' ').replace(/\^([&|<>^"%])/g, '$1').replace(/\\\r?\n/g, ' ')
    // 1. -b '...' / -b "..." / --cookie '...' / --cookie "..."
    const mFlag = unescaped.match(/(?:^|\s)(?:-b|--cookie)\s+(?:'([^']+)'|"([^"]+)")/i)
    if (mFlag) return (mFlag[1] || mFlag[2] || '').trim()
    // 2. -H 'cookie: ...' / -H "cookie: ..."
    const mHdr = unescaped.match(/-H\s+(?:'cookie:\s*([^']+)'|"cookie:\s*([^"]+)")/i)
    if (mHdr) return (mHdr[1] || mHdr[2] || '').trim()
  }
  // Format Netscape cookies.txt (7 colonnes séparées par des tabulations)
  if (s.includes('\t') && /youtube\.com/i.test(s)) {
    const pairs = []
    for (const line of s.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue
      const cols = line.split('\t')
      if (cols.length >= 7 && /youtube\.com/i.test(cols[0]) && cols[5]) {
        pairs.push(`${cols[5].trim()}=${cols[6].trim()}`)
      }
    }
    if (pairs.length) return pairs.join('; ')
  }
  // En-tête brut "cookie: VISITOR_INFO1_LIVE=..."
  s = s.replace(/^cookie:\s*/i, '').trim()
  return s
}

async function resolveDownloadConfig() {
  if (dlCfgCache.data && Date.now() - dlCfgCache.ts < 15000) return dlCfgCache.data
  let downloadApiKey = ''
  let youtubeCookie = ''
  let downloadProxyUrl = ''
  let cobaltApiUrl = ''
  try {
    const cfg = await YoutubeConfig.findOne({ singleton: 'youtube' }).lean()
    if (cfg) {
      downloadApiKey = decrypt(cfg.downloadApiKey) || ''
      youtubeCookie = decrypt(cfg.youtubeCookie) || ''
      downloadProxyUrl = decrypt(cfg.downloadProxyUrl) || ''
      cobaltApiUrl = cfg.cobaltApiUrl || ''
    }
  } catch (_) {}
  if (!downloadApiKey) downloadApiKey = process.env.YOUTUBE_DOWNLOAD_API_KEY || process.env.LOADER_API_KEY || ''
  if (!youtubeCookie) youtubeCookie = process.env.YOUTUBE_COOKIE || ''
  if (!downloadProxyUrl) downloadProxyUrl = process.env.YOUTUBE_PROXY_URL || ''
  if (!cobaltApiUrl) cobaltApiUrl = process.env.COBALT_API_URL || ''

  const data = {
    downloadApiKey: downloadApiKey.trim(),
    youtubeCookie: extractCookieFromInput(youtubeCookie),
    downloadProxyUrl: downloadProxyUrl.trim(),
    cobaltApiUrl: cobaltApiUrl.trim().replace(/\/+$/, ''),
  }
  dlCfgCache = { ts: Date.now(), data }
  return data
}

// ── Détection de FFmpeg système (optionnel sur hébergement mutualisé cPanel) ──
let ffmpegAvailable = null
function checkSystemFfmpeg() {
  if (ffmpegAvailable !== null) return Promise.resolve(ffmpegAvailable)
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-version'], { timeout: 3000 }, (err) => {
      ffmpegAvailable = !err
      resolve(ffmpegAvailable)
    })
  })
}
function resolveFfmpegPath() {
  return 'ffmpeg'
}

// ── Dossier temporaire + nettoyage automatique (protège le disque VPS) ──
const TMP_DIR = path.join(os.tmpdir(), 'katdtube-downloads')
const JOB_TTL_MS = 10 * 60 * 1000 // 10 min après fin du job
const MAX_CONCURRENT_JOBS = 4
const MAX_DOWNLOAD_BYTES = 280 * 1024 * 1024 // 280 Mo max par téléchargement
const MAX_TMP_DIR_BYTES = 600 * 1024 * 1024 // 600 Mo max au total dans /tmp

try {
  fs.mkdirSync(TMP_DIR, { recursive: true })
  for (const name of fs.readdirSync(TMP_DIR)) {
    try { fs.unlinkSync(path.join(TMP_DIR, name)) } catch (_) {}
  }
} catch (_) {}

// ── Clients Innertube mis en cache ──
const CLIENT_UA = {
  IOS: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  ANDROID: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
  ANDROID_VR: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  TV: 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version',
  WEB: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}

const innertubeCache = new Map()
async function getClient(clientType, dlCfg) {
  const cacheKey = `${clientType}:${dlCfg.youtubeCookie ? 'c' : ''}:${dlCfg.downloadProxyUrl ? 'p' : ''}`
  const existing = innertubeCache.get(cacheKey)
  if (existing && Date.now() - existing.ts < 20 * 60 * 1000) return existing.yt
  const needsPlayer = clientType === 'WEB' || clientType === 'TV'
  const opts = {
    client_type: clientType,
    retrieve_player: needsPlayer,
  }
  if (dlCfg.youtubeCookie) opts.cookie = dlCfg.youtubeCookie
  if (dlCfg.downloadProxyUrl) {
    opts.fetch = (input, init) => smartFetch(input, init, dlCfg.downloadProxyUrl)
  }
  const yt = await Innertube.create(opts)
  innertubeCache.set(cacheKey, { yt, ts: Date.now() })
  return yt
}

let visitorCache = { ts: 0, value: '' }
async function getFreshVisitorData(dlCfg) {
  if (visitorCache.value && Date.now() - visitorCache.ts < 15 * 60 * 1000) return visitorCache.value
  try {
    const r = await smartFetch('https://youtubei.googleapis.com/youtubei/v1/visitor_id?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': CLIENT_UA.IOS,
        ...(dlCfg.youtubeCookie ? { Cookie: dlCfg.youtubeCookie } : {}),
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'IOS',
            clientVersion: '20.10.4',
            deviceMake: 'Apple',
            deviceModel: 'iPhone16,2',
            osName: 'iPhone',
            osVersion: '18.3.2.22D82',
            hl: 'fr',
            gl: 'CM',
          },
        },
      }),
      signal: AbortSignal.timeout(7000),
    }, dlCfg.downloadProxyUrl)
    const d = await r.json().catch(() => ({}))
    if (d?.responseContext?.visitorData) {
      visitorCache = { ts: Date.now(), value: d.responseContext.visitorData }
      return visitorCache.value
    }
  } catch (_) {}
  return ''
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

async function probeStreamUrl(url, ua, proxyUrl = '') {
  if (!url) return false
  try {
    const res = await smartFetch(url, {
      headers: { 'User-Agent': ua || CLIENT_UA.IOS, Range: 'bytes=0-1023' },
      signal: AbortSignal.timeout(7000),
    }, proxyUrl)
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

// Normalise les objets format issus de raw youtubei.googleapis.com (camelCase) et youtubei.js (snake_case)
function normalizeRawFormat(f) {
  return {
    itag: f.itag,
    url: f.url || '',
    mime_type: f.mime_type || f.mimeType || '',
    content_length: Number(f.content_length || f.contentLength) || 0,
    bitrate: Number(f.bitrate) || 0,
    height: Number(f.height) || 0,
    fps: Number(f.fps) || 30,
    quality_label: f.quality_label || f.qualityLabel || '',
    audio_track: f.audio_track || (f.audioTrack ? {
      audio_is_default: !!f.audioTrack.audioIsDefault,
      display_name: f.audioTrack.displayName || '',
    } : null),
    decipher: typeof f.decipher === 'function' ? f.decipher.bind(f) : null,
  }
}

function pickBestAudio(adaptiveFormats, preferSmall = false) {
  const audios = (adaptiveFormats || []).map(normalizeRawFormat).filter((f) => {
    const m = String(f.mime_type || '').toLowerCase()
    return m.startsWith('audio/mp4') || m.startsWith('audio/webm')
  })
  if (!audios.length) return null

  const isOriginal = (f) => {
    const t = f.audio_track
    if (!t) return 2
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
    return preferSmall ? (a.bitrate - b.bitrate) : (b.bitrate - a.bitrate)
  })
  return audios[0]
}

function pickBestVideo(adaptiveFormats, targetHeight, maxBytes = MAX_DOWNLOAD_BYTES) {
  const allVids = (adaptiveFormats || []).map(normalizeRawFormat).filter((f) => {
    const m = String(f.mime_type || '').toLowerCase()
    return m.startsWith('video/mp4') || m.startsWith('video/webm')
  })
  if (!allVids.length) return null

  const parseH = (f) => {
    if (f.height > 0) return f.height
    const m = String(f.quality_label || '').match(/(\d{3,4})p/)
    return m ? Number(m[1]) : 0
  }
  const isAvc1 = (f) => String(f.mime_type || '').toLowerCase().includes('avc1')
  const isMp4 = (f) => String(f.mime_type || '').toLowerCase().startsWith('video/mp4')

  const filterPool = (pool) => {
    const withinBudget = pool.filter((f) => f.content_length === 0 || f.content_length <= maxBytes)
    const active = withinBudget.length ? withinBudget : pool
    const leTarget = active.filter((f) => parseH(f) > 0 && parseH(f) <= targetHeight)
    if (leTarget.length) {
      leTarget.sort((a, b) => {
        const hDiff = parseH(b) - parseH(a)
        if (hDiff !== 0) return hDiff
        return a.fps - b.fps
      })
      return leTarget[0]
    }
    active.sort((a, b) => parseH(a) - parseH(b))
    return active[0]
  }

  const avc1Pool = allVids.filter((f) => isMp4(f) && isAvc1(f))
  if (avc1Pool.length) return filterPool(avc1Pool)
  const mp4Pool = allVids.filter(isMp4)
  if (mp4Pool.length) return filterPool(mp4Pool)
  return filterPool(allVids)
}

async function selectFromStreamingData(sd, title, durationSec, clientType, ua, player, spec, proxyUrl, hasFfmpeg = false) {
  const formats = (sd.formats || []).map(normalizeRawFormat)
  const adaptiveFormats = (sd.adaptive_formats || sd.adaptiveFormats || []).map(normalizeRawFormat)

  if (spec.isAudio) {
    const audioFmt = pickBestAudio(adaptiveFormats, false)
    const audioUrl = await resolveFormatUrl(audioFmt, player)
    if (audioUrl && await probeStreamUrl(audioUrl, ua, proxyUrl)) {
      const wantConvert = spec.fmt === 'mp3' && hasFfmpeg
      return {
        mode: wantConvert ? 'audio_convert' : 'direct',
        actualExt: wantConvert ? 'mp3' : (String(audioFmt.mime_type || '').includes('webm') ? 'webm' : 'm4a'),
        clientType,
        ua,
        title,
        durationSec,
        audioUrl,
        audioLength: audioFmt.content_length || 0,
        audioMime: (audioFmt.mime_type || 'audio/mp4').split(';')[0],
      }
    }
    return null
  }

  // Sans FFmpeg (hébergement mutualisé cPanel) ou en 360p : flux progressif MP4 audio+vidéo direct prioritaire
  if ((spec.fmt === '360' || !hasFfmpeg) && formats.length > 0) {
    const prog = formats.find((f) => String(f.mime_type || '').startsWith('video/mp4')) || formats[0]
    const progUrl = await resolveFormatUrl(prog, player)
    if (progUrl && await probeStreamUrl(progUrl, ua, proxyUrl)) {
      return {
        mode: 'direct',
        actualExt: 'mp4',
        clientType,
        ua,
        title,
        durationSec,
        directUrl: progUrl,
        directLength: prog.content_length || 0,
        directMime: 'video/mp4',
      }
    }
  }

  if (hasFfmpeg) {
    const audioFmt = pickBestAudio(adaptiveFormats, false)
    const audioSize = audioFmt?.content_length || 0
    const videoBudget = Math.max(30 * 1024 * 1024, MAX_DOWNLOAD_BYTES - audioSize)
    const videoFmt = pickBestVideo(adaptiveFormats, spec.height, videoBudget)

    const [videoUrl, audioUrl] = await Promise.all([
      resolveFormatUrl(videoFmt, player),
      resolveFormatUrl(audioFmt, player),
    ])

    if (videoUrl && audioUrl) {
      const [vOk, aOk] = await Promise.all([
        probeStreamUrl(videoUrl, ua, proxyUrl),
        probeStreamUrl(audioUrl, ua, proxyUrl),
      ])
      if (vOk && aOk) {
        const totalBytes = (videoFmt.content_length || 0) + audioSize
        if (totalBytes > MAX_DOWNLOAD_BYTES) {
          const smallAudio = pickBestAudio(adaptiveFormats, true)
          const smallVid = pickBestVideo(adaptiveFormats, 360, MAX_DOWNLOAD_BYTES)
          const [svUrl, saUrl] = await Promise.all([
            resolveFormatUrl(smallVid, player),
            resolveFormatUrl(smallAudio, player),
          ])
          const smallTotal = (smallVid?.content_length || 0) + (smallAudio?.content_length || 0)
          if (svUrl && saUrl && smallTotal <= MAX_DOWNLOAD_BYTES && await probeStreamUrl(svUrl, ua, proxyUrl)) {
            return {
              mode: 'mux',
              actualExt: 'mp4',
              clientType,
              ua,
              title,
              durationSec,
              videoUrl: svUrl,
              videoLength: smallVid.content_length || 0,
              videoMime: (smallVid.mime_type || 'video/mp4').split(';')[0],
              audioUrl: saUrl,
              audioLength: smallAudio.content_length || 0,
              audioMime: (smallAudio.mime_type || 'audio/mp4').split(';')[0],
              resolvedQuality: smallVid.quality_label || '360p',
            }
          }
          throw new Error('Cette vidéo est trop volumineuse (> 280 Mo) dans ce format. Choisissez 360p ou un format Audio (M4A/MP3).')
        }
        return {
          mode: 'mux',
          actualExt: 'mp4',
          clientType,
          ua,
          title,
          durationSec,
          videoUrl,
          videoLength: videoFmt.content_length || 0,
          videoMime: (videoFmt.mime_type || 'video/mp4').split(';')[0],
          audioUrl,
          audioLength: audioSize,
          audioMime: (audioFmt.mime_type || 'audio/mp4').split(';')[0],
          resolvedQuality: videoFmt.quality_label || `${spec.height}p`,
        }
      }
    }
  }

  if (formats.length > 0) {
    const prog = formats.find((f) => String(f.mime_type || '').startsWith('video/mp4')) || formats[0]
    const progUrl = await resolveFormatUrl(prog, player)
    if (progUrl && await probeStreamUrl(progUrl, ua, proxyUrl)) {
      return {
        mode: 'direct',
        actualExt: 'mp4',
        clientType,
        ua,
        title,
        durationSec,
        directUrl: progUrl,
        directLength: prog.content_length || 0,
        directMime: 'video/mp4',
      }
    }
  }

  return null
}

// ── Moteur 1 : API externe video-download-api.com / loader.to (si clé configurée) ──
async function runExternalLoaderApi(job, videoId, spec, dlCfg, setProg) {
  const apiKey = dlCfg.downloadApiKey
  if (!apiKey) return false

  setProg(150, 'Connexion au moteur de conversion haute vitesse…')
  const initUrl = `https://loader.to/ajax/download.php?button=1&start=1&end=1&format=${encodeURIComponent(spec.fmt)}&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&apikey=${encodeURIComponent(apiKey)}`
  const initRes = await fetch(initUrl, {
    headers: { 'User-Agent': CLIENT_UA.WEB },
    signal: AbortSignal.timeout(15000),
  })
  const initData = await initRes.json().catch(() => ({}))
  if (!initRes.ok || !initData?.success || !initData?.progress_url) {
    throw new Error(initData?.message || `Erreur moteur API externe (HTTP ${initRes.status})`)
  }
  if (initData.title) job.title = initData.title
  job.filename = sanitizeFilename(job.title || videoId, spec.ext)

  const start = Date.now()
  const maxWaitMs = 300000 // jusqu'à 5 min pour les vidéos longues (2h–3h)
  while (Date.now() - start < maxWaitMs) {
    await new Promise((r) => setTimeout(r, 1200))
    const pRes = await fetch(initData.progress_url, {
      headers: { 'User-Agent': CLIENT_UA.WEB },
      signal: AbortSignal.timeout(10000),
    })
    if (!pRes.ok) continue
    const pData = await pRes.json().catch(() => ({}))
    const pVal = Number(pData.progress) || 0
    if (pVal > 0) setProg(Math.min(960, Math.max(200, pVal)), pData.text || 'Conversion du fichier en cours…')
    if (pData.download_url) {
      job.mode = 'proxy'
      job.proxyUrl = pData.download_url
      job.proxyUa = CLIENT_UA.WEB
      job.proxySimple = true
      job.directRedirect = true // savenow.to envoie déjà Content-Disposition: attachment (évite tout timeout cPanel/Node sur vidéos longues)
      job.proxyUrlProxy = ''
      job.fileSize = 0
      job.mimeType = spec.ext === 'mp3' ? 'audio/mpeg' : spec.ext === 'm4a' ? 'audio/mp4' : 'video/mp4'
      job.progress = 1000
      job.status = 'done'
      job.text = 'Fichier prêt ! Téléchargement en cours…'
      job.finishedAt = Date.now()
      return true
    }
    if (pData.success === 0 && pData.text && /error|fail/i.test(pData.text)) {
      throw new Error(pData.text)
    }
  }
  throw new Error('Délai de conversion dépassé sur le serveur externe.')
}

// ── Moteur 2 : Cobalt auto-hébergé (si COBALT_API_URL configurée) ──
async function runCobaltApi(job, videoId, spec, dlCfg, setProg) {
  if (!dlCfg.cobaltApiUrl) return false
  setProg(200, 'Préparation via le moteur Cobalt…')
  const body = {
    url: `https://www.youtube.com/watch?v=${videoId}`,
    videoQuality: spec.isAudio ? '720' : spec.fmt,
    downloadMode: spec.isAudio ? 'audio' : 'auto',
    audioFormat: spec.ext === 'm4a' ? 'best' : 'mp3',
    audioBitrate: spec.bitrate === '320k' ? '320' : '192',
    filenameStyle: 'basic',
  }
  const res = await fetch(`${dlCfg.cobaltApiUrl}/`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.url || (data.status !== 'tunnel' && data.status !== 'redirect')) {
    throw new Error(data?.error?.code || `Cobalt indisponible (HTTP ${res.status})`)
  }
  job.filename = sanitizeFilename(data.filename || job.title || videoId, spec.ext)
  job.mode = 'proxy'
  job.proxyUrl = data.url
  job.proxyUa = CLIENT_UA.WEB
  job.proxySimple = true
  job.directRedirect = true
  job.proxyUrlProxy = ''
  job.fileSize = 0
  job.mimeType = spec.ext === 'mp3' ? 'audio/mpeg' : spec.ext === 'm4a' ? 'audio/mp4' : 'video/mp4'
  job.progress = 1000
  job.status = 'done'
  job.text = 'Fichier prêt ! Téléchargement en cours…'
  job.finishedAt = Date.now()
  return true
}

// ── Moteur 3A : Appels directs youtubei.googleapis.com (évite www.youtube.com 403) ──
async function extractViaGoogleApis(videoId, spec, dlCfg, hasFfmpeg) {
  const visitorData = await getFreshVisitorData(dlCfg)
  const rawClients = [
    {
      name: 'IOS',
      ua: CLIENT_UA.IOS,
      headers: { 'X-YouTube-Client-Name': '5', 'X-YouTube-Client-Version': '20.10.4' },
      client: { clientName: 'IOS', clientVersion: '20.10.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82', hl: 'fr', gl: 'CM' },
    },
    {
      name: 'ANDROID',
      ua: CLIENT_UA.ANDROID,
      headers: { 'X-YouTube-Client-Name': '3', 'X-YouTube-Client-Version': '20.10.38' },
      client: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 34, osName: 'Android', osVersion: '14', hl: 'fr', gl: 'CM' },
    },
    {
      name: 'ANDROID_VR',
      ua: CLIENT_UA.ANDROID_VR,
      headers: { 'X-YouTube-Client-Name': '28', 'X-YouTube-Client-Version': '1.65.10' },
      client: { clientName: 'ANDROID_VR', clientVersion: '1.65.10', deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, osName: 'Android', osVersion: '12L', hl: 'fr', gl: 'CM' },
    },
  ]

  const ordered = (spec.fmt === '360' || (!spec.isAudio && !hasFfmpeg))
    ? [rawClients[1], rawClients[0], rawClients[2]]
    : [rawClients[0], rawClients[1], rawClients[2]]

  let lastErr = ''
  for (const rc of ordered) {
    try {
      const r = await smartFetch('https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': rc.ua,
          ...rc.headers,
          ...(visitorData ? { 'X-Goog-Visitor-Id': visitorData } : {}),
          ...(dlCfg.youtubeCookie ? { Cookie: dlCfg.youtubeCookie } : {}),
        },
        body: JSON.stringify({
          videoId,
          context: { client: { ...rc.client, ...(visitorData ? { visitorData } : {}) } },
          contentCheckOk: true,
          racyCheckOk: true,
        }),
        signal: AbortSignal.timeout(9000),
      }, dlCfg.downloadProxyUrl)

      if (!r.ok) { lastErr = `HTTP ${r.status}`; continue }
      const data = await r.json().catch(() => ({}))
      const ps = data?.playabilityStatus?.status
      if (ps && ps !== 'OK') { lastErr = data?.playabilityStatus?.reason || ps; continue }
      if (!data?.streamingData) continue

      const title = data?.videoDetails?.title || videoId
      const dur = Number(data?.videoDetails?.lengthSeconds) || 0
      const picked = await selectFromStreamingData(data.streamingData, title, dur, rc.name, rc.ua, null, spec, dlCfg.downloadProxyUrl, hasFfmpeg)
      if (picked) return picked
    } catch (err) {
      if (err.message && err.message.includes('trop volumineuse')) throw err
      lastErr = err.message || lastErr
    }
  }
  return { _error: lastErr }
}

// ── Moteur 3B : youtubei.js multi-client (avec vraie session + cookie/proxy optionnels) ──
async function extractVerifiedStreams(videoId, spec, dlCfg) {
  const hasFfmpeg = await checkSystemFfmpeg()
  const gapiRes = await extractViaGoogleApis(videoId, spec, dlCfg, hasFfmpeg)
  if (gapiRes && !gapiRes._error) return gapiRes

  const clientOrder = (spec.fmt === '360' || (!spec.isAudio && !hasFfmpeg))
    ? ['ANDROID', 'IOS', 'TV', 'WEB']
    : ['IOS', 'ANDROID', 'TV', 'WEB']

  let lastErr = gapiRes?._error || 'Aucun flux exploitable trouvé pour cette vidéo.'

  for (const clientType of clientOrder) {
    try {
      const yt = await getClient(clientType, dlCfg)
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

      const picked = await selectFromStreamingData(sd, title, durationSec, clientType, ua, player, spec, dlCfg.downloadProxyUrl, hasFfmpeg)
      if (picked) return picked
    } catch (err) {
      if (err.message && err.message.includes('trop volumineuse')) throw err
      lastErr = err.message || lastErr
    }
  }

  throw new Error(lastErr)
}

// ── Téléchargement par tranches HTTP Range de 2 Mo (contourne le bridage 1x temps réel) ──
const CHUNK_SIZE = 2 * 1024 * 1024
const CHUNK_CONCURRENCY = 3

async function fetchRangeChunk(url, start, end, ua, proxyUrl = '', retries = 2) {
  let lastErr = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await smartFetch(url, {
        headers: { 'User-Agent': ua || CLIENT_UA.IOS, Range: `bytes=${start}-${end}` },
        signal: AbortSignal.timeout(30000),
      }, proxyUrl)
      if (res.status !== 200 && res.status !== 206) throw new Error(`HTTP ${res.status}`)
      const ab = await res.arrayBuffer()
      return Buffer.from(ab)
    } catch (err) {
      lastErr = err
      if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)))
    }
  }
  throw lastErr || new Error("Échec de téléchargement d'une tranche")
}

async function resolveRemoteLength(url, ua, expectedLength = 0, proxyUrl = '') {
  if (expectedLength > 0) return expectedLength
  try {
    const res = await smartFetch(url, {
      headers: { 'User-Agent': ua || CLIENT_UA.IOS, Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(8000),
    }, proxyUrl)
    try { await res.body?.cancel() } catch (_) {}
    const cr = res.headers.get('content-range') || ''
    const m = cr.match(/\/(\d+)$/)
    if (m) return Number(m[1]) || 0
    return Number(res.headers.get('content-length')) || 0
  } catch (_) {
    return 0
  }
}

async function downloadToFile(url, destPath, ua, onBytes, expectedLength = 0, proxyUrl = '') {
  const total = await resolveRemoteLength(url, ua, expectedLength, proxyUrl)

  if (total > 0) {
    if (total > MAX_DOWNLOAD_BYTES + 20 * 1024 * 1024) throw new Error('Taille maximale dépassée')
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
          const buf = await fetchRangeChunk(url, start, end, ua, proxyUrl)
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

  const ac = new AbortController()
  const connectTimer = setTimeout(() => ac.abort(new Error('Délai de connexion dépassé')), 30000)
  const res = await smartFetch(url, {
    headers: { 'User-Agent': ua || CLIENT_UA.IOS },
    signal: ac.signal,
  }, proxyUrl).finally(() => clearTimeout(connectTimer))
  if (!res.ok || !res.body) throw new Error(`Échec téléchargement du flux source (HTTP ${res.status})`)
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
    src.on('error', (err) => { out.destroy(); reject(err) })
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
    proc.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-1200) })
    proc.on('error', (err) => reject(new Error(`FFmpeg introuvable ou indisponible: ${err.message}`)))
    proc.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`FFmpeg a échoué (code ${code}): ${stderr.split('\n').slice(-3).join(' ')}`))
    })
  })
}

// ── Moteur 4 : Repli yt-dlp si installé sur le VPS ──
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

async function runYtDlpFallback(videoId, spec, outFile, dlCfg, onProgress) {
  const hasYtDlp = await checkYtDlp()
  if (!hasYtDlp) return false
  const ffmpegPath = resolveFfmpegPath()
  const url = `https://www.youtube.com/watch?v=${videoId}`
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--js-runtimes', 'node',
    '--extractor-args', 'youtube:player_client=ios,android,web_embedded',
    '--ffmpeg-location', ffmpegPath,
  ]
  if (dlCfg.downloadProxyUrl) args.push('--proxy', dlCfg.downloadProxyUrl)
  if (process.env.YOUTUBE_COOKIES_PATH && fs.existsSync(process.env.YOUTUBE_COOKIES_PATH)) {
    args.push('--cookies', process.env.YOUTUBE_COOKIES_PATH)
  }
  if (spec.isAudio) {
    args.push('-f', 'bestaudio/best', '-x', '--audio-format', spec.ext, '--audio-quality', spec.bitrate === '320k' ? '0' : '2', '-o', outFile, url)
  } else {
    args.push('-f', `bestvideo[height<=${spec.height}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${spec.height}][ext=mp4]/best`, '--merge-output-format', 'mp4', '-o', outFile, url)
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

function formatUserError(rawMessage, dlCfg) {
  const m = String(rawMessage || '')
  if (/trop volumineuse/i.test(m)) return m
  if (/403|LOGIN_REQUIRED|Sign in to confirm|not a bot|UNPLAYABLE/i.test(m)) {
    const hasBypass = !!(dlCfg.downloadApiKey || dlCfg.youtubeCookie || dlCfg.downloadProxyUrl || dlCfg.cobaltApiUrl)
    return hasBypass
      ? "YouTube a temporairement restreint l'accès à cette vidéo. Vérifiez votre clé API ou cookie dans Administration > Plateforme > Clés API, ou essayez un autre format."
      : "YouTube bloque les téléchargements directs depuis l'IP de l'hébergeur (erreur 403 / anti-bot). Renseignez une clé API (video-download-api.com) ou un cookie YouTube dans Administration > Plateforme > Clés API."
  }
  if (/unavailable|private|introuvable/i.test(m)) {
    return 'Cette vidéo est privée, restreinte ou indisponible au téléchargement.'
  }
  return 'Impossible de préparer le téléchargement de cette vidéo pour le moment. Veuillez réessayer.'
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

  const dlCfg = await resolveDownloadConfig()

  try {
    // 1. Moteur externe video-download-api.com / loader.to si clé configurée
    if (dlCfg.downloadApiKey) {
      try {
        const ok = await runExternalLoaderApi(job, videoId, spec, dlCfg, setProg)
        if (ok) return
      } catch (extErr) {
        console.warn(`[katdtube-dl] external loader API failed (${extErr.message}), falling back...`)
      }
    }

    // 2. Moteur Cobalt auto-hébergé si configuré
    if (dlCfg.cobaltApiUrl) {
      try {
        const ok = await runCobaltApi(job, videoId, spec, dlCfg, setProg)
        if (ok) return
      } catch (cobErr) {
        console.warn(`[katdtube-dl] cobalt API failed (${cobErr.message}), falling back...`)
      }
    }

    // 3. Moteur autonome Innertube (youtubei.googleapis.com + youtubei.js) + FFmpeg
    setProg(120, 'Analyse de la vidéo et recherche des flux…')
    let extracted = null
    try {
      extracted = await extractVerifiedStreams(videoId, spec, dlCfg)
    } catch (extractErr) {
      // 4. Repli yt-dlp si disponible sur le serveur
      const outPath = path.join(TMP_DIR, `${job.id}.${spec.ext}`)
      job.tempFiles.push(outPath)
      const usedYtDlp = await runYtDlpFallback(videoId, spec, outPath, dlCfg, setProg).catch(() => false)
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
    if (extracted.actualExt) job.ext = extracted.actualExt
    job.filename = sanitizeFilename(job.title || videoId, job.ext)

    if (extracted.mode === 'direct') {
      job.mode = 'proxy'
      job.proxyUrl = extracted.directUrl || extracted.audioUrl
      job.proxyUa = extracted.ua
      job.proxySimple = false
      job.proxyUrlProxy = dlCfg.downloadProxyUrl
      job.fileSize = extracted.directLength || extracted.audioLength || 0
      job.mimeType = extracted.directMime || extracted.audioMime || (spec.isAudio ? 'audio/mp4' : 'video/mp4')
      job.progress = 1000
      job.status = 'done'
      job.text = 'Flux prêt ! Lancement du téléchargement…'
      job.finishedAt = Date.now()
      return
    }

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
        extracted.audioLength,
        dlCfg.downloadProxyUrl
      )

      setProg(680, `Conversion en ${spec.ext.toUpperCase()} (${spec.bitrate})…`)
      const ffArgs = spec.ext === 'mp3'
        ? ['-y', '-i', inAud, '-vn', '-c:a', 'libmp3lame', '-b:a', spec.bitrate || '192k', outAud]
        : ['-y', '-i', inAud, '-vn', '-c:a', 'copy', outAud]
      await runFfmpeg(ffArgs)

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
      downloadToFile(extracted.videoUrl, inVid, extracted.ua, (r) => { vRec = r; updateMuxProgress() }, extracted.videoLength, dlCfg.downloadProxyUrl),
      downloadToFile(extracted.audioUrl, inAud, extracted.ua, (r) => { aRec = r; updateMuxProgress() }, extracted.audioLength, dlCfg.downloadProxyUrl),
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
    const friendly = formatUserError(err.message, dlCfg)
    job.status = 'error'
    job.error = friendly
    job.text = friendly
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
    status: 'running',
    progress: 80,
    text: 'Initialisation du moteur de téléchargement…',
    error: '',
    mode: null,
    filePath: null,
    fileSize: 0,
    mimeType: spec.isAudio ? (spec.ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4') : 'video/mp4',
    proxyUrl: null,
    proxyUa: null,
    proxySimple: false,
    directRedirect: false,
    proxyUrlProxy: '',
    tempFiles: [],
    createdAt: Date.now(),
    finishedAt: null,
  }
  jobs.set(id, job)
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

// Streame une URL distante vers Express (tranches Range de 2 Mo pour googlevideo, flux direct pour API externe/Cobalt)
async function streamProxyRanged(url, ua, expectedLength, req, res, mimeType, filename, options = {}) {
  const { simple = false, proxyUrl = '' } = options
  const safeName = filename || 'katdtube-media'
  res.setHeader('Content-Type', mimeType || 'application/octet-stream')
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`)
  res.setHeader('Cache-Control', 'private, no-store')

  if (typeof req.setTimeout === 'function') req.setTimeout(0)
  if (typeof res.setTimeout === 'function') res.setTimeout(0)

  if (simple) {
    // IMPORTANT : timeout uniquement sur l'établissement de la connexion (30s), JAMAIS sur le corps du flux
    // sinon les vidéos longues (> 3 min de téléchargement) seraient tronquées silencieusement !
    const ac = new AbortController()
    const connectTimer = setTimeout(() => ac.abort(new Error('Délai de connexion dépassé')), 30000)
    req.on('close', () => { if (!res.writableEnded) ac.abort() })
    let remoteRes
    try {
      remoteRes = await smartFetch(url, {
        headers: {
          'User-Agent': ua || CLIENT_UA.WEB,
          ...(req.headers.range ? { Range: req.headers.range } : {}),
        },
        signal: ac.signal,
      }, proxyUrl)
    } finally {
      clearTimeout(connectTimer)
    }
    if (!remoteRes.ok || !remoteRes.body) throw new Error(`HTTP ${remoteRes.status}`)
    if (remoteRes.status === 206) res.status(206)
    const cl = remoteRes.headers.get('content-length')
    const cr = remoteRes.headers.get('content-range')
    const ar = remoteRes.headers.get('accept-ranges')
    if (cl) res.setHeader('Content-Length', cl)
    if (cr) res.setHeader('Content-Range', cr)
    if (ar) res.setHeader('Accept-Ranges', ar)
    const src = Readable.fromWeb(remoteRes.body)
    req.on('close', () => { try { src.destroy() } catch (_) {} })
    src.on('error', () => { try { res.destroy() } catch (_) {} })
    src.pipe(res)
    return
  }

  const total = await resolveRemoteLength(url, ua, expectedLength, proxyUrl)
  if (total > 0) res.setHeader('Accept-Ranges', 'bytes')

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
      const buf = await fetchRangeChunk(url, pos, chunkEnd, ua, proxyUrl)
      if (aborted || res.destroyed) break
      const canContinue = res.write(buf)
      if (!canContinue) await new Promise((resolve) => res.once('drain', resolve))
      pos = chunkEnd + 1
    }
    if (!res.writableEnded) res.end()
    return
  }

  const ac = new AbortController()
  const connectTimer = setTimeout(() => ac.abort(new Error('Délai de connexion dépassé')), 30000)
  req.on('close', () => { if (!res.writableEnded) ac.abort() })
  let remoteRes
  try {
    remoteRes = await smartFetch(url, {
      headers: { 'User-Agent': ua || CLIENT_UA.IOS },
      signal: ac.signal,
    }, proxyUrl)
  } finally {
    clearTimeout(connectTimer)
  }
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
  extractCookieFromInput,
  startDownloadJob,
  getJobStatus,
  getJobInternal,
  streamProxyRanged,
  invalidateConfigCache,
  CLIENT_UA,
}
