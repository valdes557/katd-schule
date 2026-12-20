import { useState, useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Globe2, Plus, Trash2, CheckCircle, XCircle,
  Image, Film, Save, Loader2, Star,
  MessageCircle, CreditCard, Phone, Info, Pencil, X, FileText, Link, Music,
  KeyRound, Eye, EyeOff, Send, ShieldCheck, Sparkles, Mail, Inbox, Clock,
} from 'lucide-react'
import { platformApi, plansApi, newsApi, walletAdminApi } from '../lib/api'
import { uploadToCloudinary } from '../lib/cloudinaryUpload'
import { assertVideoWithinLimit } from '../lib/videoValidation'
import { useAuth } from '../context/AuthContext'
import RichTextEditor from '../components/ui/RichTextEditor'
import { useCachedFetch } from '../hooks/useCachedFetch'
import { cache } from '../lib/cache'
import PrivacyPolicyModal from '../components/PrivacyPolicyModal'

const TABS = [
  { id: 'identity', label: 'Identité', icon: Pencil },
  { id: 'privacy', label: 'Politique de confidentialité', icon: ShieldCheck },
  { id: 'cgu', label: "Conditions Générales (CGU)", icon: FileText },
  { id: 'posts', label: 'Social', icon: Globe2 },
  { id: 'resources', label: 'Ressources', icon: FileText },
  { id: 'about', label: 'À propos', icon: Info },
  { id: 'contacts', label: 'Contacts & Messages', icon: Phone },
  { id: 'support', label: 'Donations', icon: CreditCard },
  { id: 'experiences', label: 'Témoignages', icon: Star },
  { id: 'payments', label: 'Paiements', icon: CreditCard },
  { id: 'plans', label: 'Plans tarifaires', icon: Star },
  { id: 'api', label: 'Clés API', icon: KeyRound },
  { id: 'adsense', label: 'Google AdSense', icon: Sparkles },
  { id: 'news', label: 'News / Démos', icon: Film },
  { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
]

// ─── Identity Panel ──────────────────────────────────────────────────────────
function IdentityPanel({ platformData, refresh }) {
  const [siteName, setSiteName] = useState(platformData?.siteName || 'KATD-SCHÜLE')
  const [logo, setLogo] = useState(platformData?.logo || '')
  const [logoFile, setLogoFile] = useState(null)
  const [preview, setPreview] = useState('')
  const [saving, setSaving] = useState(false)
  const logoRef = useRef()

  useEffect(() => {
    setSiteName(platformData?.siteName || 'KATD-SCHÜLE')
    setLogo(platformData?.logo || '')
  }, [platformData?.siteName, platformData?.logo])

  const handleLogo = (e) => {
    const f = e.target.files?.[0] || null
    setLogoFile(f)
    setPreview(f ? URL.createObjectURL(f) : '')
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      let logoUrl = logo
      if (logoFile) {
        const r = await platformApi.uploadImages([logoFile])
        if (Array.isArray(r.data) && r.data[0]) logoUrl = r.data[0]
      }
      await platformApi.update({ siteName: siteName.trim() || 'KATD-SCHÜLE', logo: logoUrl })
      setLogo(logoUrl); setLogoFile(null); setPreview('')
      cache.invalidate('/platform')
      refresh()
      alert('Identité de la plateforme enregistrée ✅')
    } catch (err) { alert(err.message) }
    setSaving(false)
  }

  const currentLogo = preview || logo

  return (
    <div className="bg-white border border-gray-100 rounded-xl p-5 space-y-5 max-w-xl">
      <div>
        <h3 className="text-sm font-bold text-gray-900">Identité de la plateforme</h3>
        <p className="text-xs text-gray-500 mt-0.5">Nom et logo affichés dans la barre de navigation de la page d'accueil.</p>
      </div>

      <div>
        <label className="text-xs font-medium text-gray-600 block mb-1">Nom de la plateforme</label>
        <input value={siteName} onChange={(e) => setSiteName(e.target.value)} className="input text-sm w-full" placeholder="KATD-SCHÜLE" />
      </div>

      <div>
        <label className="text-xs font-medium text-gray-600 block mb-2">Logo</label>
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-xl bg-blue-600 flex items-center justify-center overflow-hidden flex-shrink-0">
            {currentLogo ? (
              <img src={currentLogo} alt="logo" className="w-full h-full object-cover" />
            ) : (
              <Globe2 size={24} className="text-white" />
            )}
          </div>
          <div className="space-y-1">
            <button type="button" onClick={() => logoRef.current?.click()} className="btn-ghost text-sm border border-dashed border-gray-300 justify-center py-2 px-4 hover:border-blue-400">
              <Image size={14} className="text-blue-500" /> {logoFile ? logoFile.name : 'Choisir une image'}
            </button>
            <input ref={logoRef} type="file" accept="image/*" className="hidden" onChange={handleLogo} />
            <p className="text-[11px] text-gray-400">PNG/JPG recommandé, format carré.</p>
          </div>
        </div>
      </div>

      <div className="pt-2">
        <button onClick={handleSave} disabled={saving} className="btn-primary text-sm">
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Enregistrer
        </button>
      </div>
    </div>
  )
}

// ─── Privacy Policy Panel ──────────────────────────────────────────────────────────
function PrivacyPolicyPanel({ platformData, refresh }) {
  const [privacy, setPrivacy] = useState(platformData?.help?.privacy || '')
  const [saving, setSaving] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [success, setSuccess] = useState('')

  useEffect(() => {
    setPrivacy(platformData?.help?.privacy || '')
  }, [platformData?.help?.privacy])

  const handleSave = async () => {
    setSaving(true)
    setSuccess('')
    try {
      const updatedHelp = { ...(platformData?.help || {}), privacy: privacy.trim() }
      await platformApi.update({ help: updatedHelp })
      cache.invalidate('/platform')
      refresh()
      setSuccess('Politique de confidentialité enregistrée avec succès !')
      setTimeout(() => setSuccess(''), 5000)
    } catch (err) {
      alert(err.message || 'Erreur lors de la sauvegarde')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-white border border-gray-100 rounded-xl p-6 space-y-5 max-w-3xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
            <ShieldCheck size={20} className="text-blue-600" /> Politique de confidentialité
          </h3>
          <p className="text-xs text-gray-500 mt-1">
            Ce texte officiel est présenté obligatoirement à tous les nouveaux utilisateurs et établissements lors de leur inscription. Ils doivent impérativement le lire et l'accepter pour créer leur compte et accéder à la plateforme.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowPreview(true)}
          className="btn-secondary text-xs flex items-center gap-1.5 shrink-0"
        >
          <Eye size={14} /> Aperçu utilisateur
        </button>
      </div>

      {success && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl p-3 flex items-center gap-2">
          <CheckCircle size={15} className="text-emerald-600" />
          <span>{success}</span>
        </div>
      )}

      <div>
        <label className="text-xs font-semibold text-gray-700 block mb-1.5">
          Contenu de la politique de confidentialité
        </label>
        <textarea
          rows={14}
          value={privacy}
          onChange={(e) => setPrivacy(e.target.value)}
          placeholder="Rédigez ici la politique de confidentialité de votre plateforme..."
          className="input w-full font-mono text-xs sm:text-sm leading-relaxed p-4 resize-y"
        />
        <p className="text-[11px] text-gray-400 mt-1">
          Astuce : vous pouvez structurer le texte avec des numéros de section et des paragraphes clairs.
        </p>
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-gray-100">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="btn-primary text-sm flex items-center gap-2"
        >
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
          Enregistrer la politique de confidentialité
        </button>
      </div>

      {showPreview && (
        <PrivacyPolicyModal
          isOpen={true}
          onClose={() => setShowPreview(false)}
        />
      )}
    </div>
  )
}

// ─── CGU Panel (Conditions Générales d'Utilisation) ──────────────────────────
function CguPanel({ platformData, refresh }) {
  const [terms, setTerms] = useState(platformData?.help?.terms || '')
  const [saving, setSaving] = useState(false)
  const [success, setSuccess] = useState('')

  useEffect(() => {
    setTerms(platformData?.help?.terms || '')
  }, [platformData?.help?.terms])

  const handleSave = async () => {
    setSaving(true)
    setSuccess('')
    try {
      const updatedHelp = { ...(platformData?.help || {}), terms: terms.trim() }
      await platformApi.update({ help: updatedHelp })
      cache.invalidate('/platform')
      refresh()
      setSuccess("Conditions Générales d'Utilisation (CGU) enregistrées avec succès !")
      setTimeout(() => setSuccess(''), 5000)
    } catch (err) {
      alert(err.message || 'Erreur lors de la sauvegarde')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-white border border-gray-100 rounded-xl p-6 space-y-5 max-w-3xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
            <FileText size={20} className="text-blue-600" /> Conditions Générales d'Utilisation (CGU)
          </h3>
          <p className="text-xs text-gray-500 mt-1">
            Ce texte officiel définit les règles régissant l'utilisation de la plateforme KATD-SCHÜLE. Il est affiché publiquement sur la page <a href="/cgu" target="_blank" rel="noreferrer" className="text-blue-600 underline font-medium">/cgu</a> accessible depuis le menu principal et le pied de page.
          </p>
        </div>
        <a
          href="/cgu"
          target="_blank"
          rel="noreferrer"
          className="btn-secondary text-xs flex items-center gap-1.5 shrink-0"
        >
          <Eye size={14} /> Voir la page publique
        </a>
      </div>

      {success && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl p-3 flex items-center gap-2">
          <CheckCircle size={15} className="text-emerald-600" />
          <span>{success}</span>
        </div>
      )}

      <div>
        <label className="text-xs font-semibold text-gray-700 block mb-1.5">
          Contenu des Conditions Générales d'Utilisation
        </label>
        <textarea
          rows={16}
          value={terms}
          onChange={(e) => setTerms(e.target.value)}
          placeholder="Rédigez ici les termes et conditions générales d'utilisation de KATD-SCHÜLE..."
          className="input w-full font-mono text-xs sm:text-sm leading-relaxed p-4 resize-y"
        />
        <p className="text-[11px] text-gray-400 mt-1">
          Astuce : vous pouvez structurer le texte avec des titres d'articles (ex: Article 1 - Objet, Article 2 - Inscription, etc.).
        </p>
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-gray-100">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="btn-primary text-sm flex items-center gap-2"
        >
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
          Enregistrer les CGU
        </button>
      </div>
    </div>
  )
}

// ─── AdSense Panel (Monétisation Google AdSense du Blog) ─────────────────────
function AdSensePanel({ platformData, refresh }) {
  const [client, setClient] = useState(platformData?.adsense?.client || '')
  const [blogSlot, setBlogSlot] = useState(platformData?.adsense?.blogSlot || '')
  const [enabled, setEnabled] = useState(!!platformData?.adsense?.enabled)
  const [saving, setSaving] = useState(false)
  const [success, setSuccess] = useState('')

  useEffect(() => {
    setClient(platformData?.adsense?.client || '')
    setBlogSlot(platformData?.adsense?.blogSlot || '')
    setEnabled(!!platformData?.adsense?.enabled)
  }, [platformData?.adsense])

  const handleSave = async () => {
    setSaving(true)
    setSuccess('')
    try {
      await platformApi.update({
        adsense: {
          client: client.trim(),
          blogSlot: blogSlot.trim(),
          enabled,
        },
      })
      cache.invalidate('/platform')
      refresh()
      setSuccess('Configuration Google AdSense enregistrée avec succès !')
      setTimeout(() => setSuccess(''), 5000)
    } catch (err) {
      alert(err.message || 'Erreur lors de la sauvegarde')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-white border border-gray-100 rounded-xl p-6 space-y-5 max-w-2xl">
      <div>
        <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
          <Sparkles size={20} className="text-amber-500" /> Monétisation Google AdSense (Blog)
        </h3>
        <p className="text-xs text-gray-500 mt-1">
          Configurez vos blocs d'annonces Google AdSense qui s'afficheront sur le fil des articles et les pages de lecture du blog.
        </p>
      </div>

      <div className="bg-amber-50/70 border border-amber-200/70 rounded-xl p-4 text-xs text-amber-900 space-y-1">
        <p className="font-semibold flex items-center gap-1.5">
          <Info size={14} className="text-amber-600" /> Comment obtenir vos identifiants AdSense :
        </p>
        <p>1. Connectez-vous sur votre compte <b>Google AdSense</b> (adsense.google.com).</p>
        <p>2. Récupérez votre <b>ID éditeur</b> (ex: <code className="bg-amber-100 px-1 py-0.5 rounded font-mono">ca-pub-1234567890123456</code>) dans Compte &gt; Paramètres.</p>
        <p>3. Créez un bloc d'annonce Display responsive et copiez le <b>data-ad-slot</b> (ex: <code className="bg-amber-100 px-1 py-0.5 rounded font-mono">9876543210</code>).</p>
      </div>

      <div className="space-y-4">
        <label className="flex items-center gap-3 p-3 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100/70 cursor-pointer transition">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="w-4 h-4 text-blue-600 rounded focus:ring-blue-500"
          />
          <div>
            <span className="text-sm font-semibold text-gray-900 block">Activer les bannières Google AdSense sur le blog</span>
            <span className="text-xs text-gray-500">Les annonces s'afficheront automatiquement aux lecteurs d'articles.</span>
          </div>
        </label>

        <div>
          <label className="text-xs font-semibold text-gray-700 block mb-1">
            Identifiant Éditeur AdSense (Client ID)
          </label>
          <input
            type="text"
            value={client}
            onChange={(e) => setClient(e.target.value)}
            placeholder="ca-pub-1234567890123456"
            className="input text-sm w-full font-mono"
          />
        </div>

        <div>
          <label className="text-xs font-semibold text-gray-700 block mb-1">
            ID du bloc d'annonce pour le Blog (Blog Slot ID)
          </label>
          <input
            type="text"
            value={blogSlot}
            onChange={(e) => setBlogSlot(e.target.value)}
            placeholder="1234567890"
            className="input text-sm w-full font-mono"
          />
        </div>
      </div>

      {success && (
        <div className="text-xs font-medium text-green-700 bg-green-50 border border-green-200 rounded-lg p-3 flex items-center gap-2">
          <CheckCircle size={15} /> {success}
        </div>
      )}

      <div className="pt-2">
        <button onClick={handleSave} disabled={saving} className="btn-primary text-sm flex items-center gap-2">
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Enregistrer la configuration
        </button>
      </div>
    </div>
  )
}

// ─── Posts Panel ─────────────────────────────────────────────────────────────
const MEDIA_TYPES = [
  { id: 'photo', label: 'Photo', icon: '🖼️' },
  { id: 'video', label: 'Vidéo', icon: '🎬' },
  { id: 'audio', label: 'Audio', icon: '🎵' },
]
const CATEGORIES = ['Éducation', 'Sport', 'Culture', 'Sciences', 'Technologie']
const TYPE_ICON = { photo: '🖼️', video: '🎬', audio: '🎵', text: '📝' }

function PostsPanel() {
  const [posts, setPosts] = useState([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [mediaType, setMediaType] = useState('photo')
  const [form, setForm] = useState({ title: '', content: '', category: '', videoUrl: '', duration: '' })
  const [imageFiles, setImageFiles] = useState([])
  const [audioFile, setAudioFile] = useState(null)
  const [videoFile, setVideoFile] = useState(null)
  const [previews, setPreviews] = useState([])
  const imageRef = useRef()
  const audioRef = useRef()
  const videoRef = useRef()

  useEffect(() => {
    platformApi.getFeed(1).then((r) => setPosts(r.data || [])).finally(() => setLoading(false))
  }, [])

  const handleImages = (e) => {
    const files = Array.from(e.target.files)
    setImageFiles(files)
    setPreviews(files.map((f) => URL.createObjectURL(f)))
  }

  const resetForm = () => {
    setForm({ title: '', content: '', category: '', videoUrl: '', duration: '' })
    setImageFiles([]); setAudioFile(null); setVideoFile(null); setPreviews([])
  }

  const handleCreate = async (e) => {
    e.preventDefault()
    setSubmitting(true)
    try {
      // Médias envoyés en DIRECT à Cloudinary, puis POST JSON des URLs.
      const payload = { mediaType }
      Object.entries(form).forEach(([k, v]) => { if (v) payload[k] = v })
      if (imageFiles.length) {
        const ups = []
        for (const f of imageFiles) ups.push(await uploadToCloudinary(f, { resourceType: 'image' }))
        payload.images = ups.map((u) => u.secureUrl)
        payload.mediaWidth = ups[0]?.width
        payload.mediaHeight = ups[0]?.height
      }
      if (videoFile) {
        const u = await uploadToCloudinary(videoFile, { resourceType: 'video' })
        payload.videoUrl = u.secureUrl
        payload.thumbnail = u.thumbnailUrl
        payload.mediaWidth = u.width
        payload.mediaHeight = u.height
      }
      if (audioFile) {
        const u = await uploadToCloudinary(audioFile, { resourceType: 'video' })
        payload.audioUrl = u.secureUrl
      }
      const r = await platformApi.createPostJson(payload)
      if (r.success) { setPosts((p) => [r.data, ...p]); resetForm() }
      else alert(r.message || 'Erreur')
    } catch (err) { alert(err.message) }
    setSubmitting(false)
  }

  const [editPost, setEditPost] = useState(null)
  const [editForm, setEditForm] = useState({ title: '', content: '', category: '' })
  const [updating, setUpdating] = useState(false)

  const handleDelete = async (id) => {
    if (!confirm('Supprimer cette publication ?')) return
    await platformApi.deletePost(id)
    setPosts((p) => p.filter((x) => x._id !== id))
  }

  const openEdit = (p) => { setEditPost(p); setEditForm({ title: p.title || '', content: p.content || '', category: p.category || '' }) }

  const handleUpdate = async (e) => {
    e.preventDefault()
    if (!editPost) return
    setUpdating(true)
    try {
      const r = await platformApi.updatePost(editPost._id, editForm)
      if (r.success) {
        setPosts((p) => p.map((x) => x._id === editPost._id ? r.data : x))
        setEditPost(null)
      } else alert(r.message || 'Erreur')
    } catch (err) { alert(err.message) }
    setUpdating(false)
  }

  return (
    <div className="space-y-6">
      {/* ── Create form ── */}
      <div className="bg-white border border-gray-100 rounded-xl p-5">
        <h3 className="text-sm font-bold text-gray-900 mb-4 flex items-center gap-2">
          <Plus size={14} className="text-blue-600" /> Nouvelle publication multimédia
        </h3>

        {/* Media type selector */}
        <div className="flex gap-2 mb-4">
          {MEDIA_TYPES.map((t) => (
            <button
              key={t.id} type="button"
              onClick={() => { setMediaType(t.id); resetForm() }}
              className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium border transition-all ${
                mediaType === t.id ? 'bg-blue-600 text-white border-blue-600' : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-blue-300'
              }`}
            >
              <span>{t.icon}</span> {t.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleCreate} className="space-y-3">
          <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="input text-sm w-full" placeholder="Titre *" />
          <textarea required value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} rows={3} className="input text-sm resize-none w-full" placeholder="Description *" />

          <div className="grid grid-cols-2 gap-3">
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="input text-sm">
              <option value="">Catégorie</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <input value={form.duration} onChange={(e) => setForm({ ...form, duration: e.target.value })} className="input text-sm" placeholder="Durée ex: 3:45 (optionnel)" />
          </div>

          {/* Media-type-specific upload */}
          {mediaType === 'photo' && (
            <div>
              <button type="button" onClick={() => imageRef.current?.click()} className="btn-ghost text-sm border border-dashed border-gray-300 w-full justify-center py-3 hover:border-blue-400">
                <Image size={15} className="text-blue-500" /> Sélectionner les photos (max 5)
              </button>
              <input ref={imageRef} type="file" accept="image/*" multiple className="hidden" onChange={handleImages} />
              {previews.length > 0 && (
                <div className="flex gap-2 mt-2 flex-wrap">
                  {previews.map((p, i) => <img key={i} src={p} alt="" className="w-20 h-14 object-cover rounded-lg border border-gray-200" />)}
                </div>
              )}
            </div>
          )}

          {mediaType === 'video' && (
            <div className="space-y-2">
              <div>
                <input value={form.videoUrl} onChange={(e) => setForm({ ...form, videoUrl: e.target.value })} className="input text-sm w-full" placeholder="URL YouTube / lien vidéo externe (optionnel)" />
              </div>
              <div className="text-xs text-gray-400 text-center">— ou uploader un fichier vidéo —</div>
              <button type="button" onClick={() => videoRef.current?.click()} className="btn-ghost text-sm border border-dashed border-gray-300 w-full justify-center py-3 hover:border-blue-400">
                <Film size={15} className="text-purple-500" /> {videoFile ? videoFile.name : 'Sélectionner une vidéo (MP4, MOV…)'}
              </button>
              <input ref={videoRef} type="file" accept="video/*" className="hidden" onChange={async (e) => { const f = e.target.files?.[0] || null; if (!f) return setVideoFile(null); try { await assertVideoWithinLimit(f); setVideoFile(f) } catch (err) { alert(err.message) } }} />
            </div>
          )}

          {mediaType === 'audio' && (
            <div>
              <button type="button" onClick={() => audioRef.current?.click()} className="btn-ghost text-sm border border-dashed border-gray-300 w-full justify-center py-3 hover:border-blue-400">
                <Star size={15} className="text-green-500" /> {audioFile ? audioFile.name : 'Sélectionner un fichier audio (MP3, WAV…)'}
              </button>
              <input ref={audioRef} type="file" accept="audio/*" className="hidden" onChange={(e) => setAudioFile(e.target.files?.[0] || null)} />
              {audioFile && (
                <audio controls src={URL.createObjectURL(audioFile)} className="w-full mt-2 rounded-lg" />
              )}
            </div>
          )}

          <button type="submit" disabled={submitting} className="btn-primary text-sm">
            {submitting ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            Publier
          </button>
        </form>
      </div>

      {/* ── Posts list ── */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-gray-900">Publications ({posts.length})</h3>
        {loading ? (
          <div className="text-center py-8"><Loader2 size={24} className="animate-spin text-blue-600 mx-auto" /></div>
        ) : posts.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-8">Aucune publication</p>
        ) : (
          posts.map((p) => (
            <div key={p._id} className="bg-white border border-gray-100 rounded-xl p-4 flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-14 h-12 rounded-lg bg-gray-100 flex items-center justify-center flex-shrink-0 overflow-hidden">
                  {p.thumbnail || p.images?.[0]
                    ? <img src={p.thumbnail || p.images[0]} className="w-full h-full object-cover" alt="" />
                    : <span className="text-xl">{TYPE_ICON[p.type] || '📝'}</span>
                  }
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 mb-0.5">
                    <span className="text-[10px] bg-gray-100 px-1.5 py-0.5 rounded font-medium text-gray-500">{p.type?.toUpperCase()}</span>
                    {p.category && <span className="text-[10px] bg-blue-50 px-1.5 py-0.5 rounded text-blue-600">{p.category}</span>}
                  </div>
                  {p.title && <div className="text-sm font-semibold text-gray-900 truncate">{p.title}</div>}
                  <p className="text-xs text-gray-500 line-clamp-1">{p.content}</p>
                  <div className="flex items-center gap-3 mt-1 text-[10px] text-gray-400">
                    <span>👍 {p.likes?.length || 0}</span>
                    <span>💬 {p.comments?.length || 0}</span>
                    <span>👁 {p.views || 0}</span>
                    <span>⬇️ {p.downloads || 0}</span>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button onClick={() => openEdit(p)} className="text-blue-400 hover:text-blue-600 p-1"><Pencil size={14} /></button>
                <button onClick={() => handleDelete(p._id)} className="text-red-400 hover:text-red-600 p-1"><Trash2 size={15} /></button>
              </div>
            </div>
          ))
        )}
      </div>
      {/* Edit modal */}
      {editPost && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-gray-900">Modifier la publication</h3>
              <button onClick={() => setEditPost(null)} className="p-1 hover:bg-gray-100 rounded"><X size={18} /></button>
            </div>
            <form onSubmit={handleUpdate} className="space-y-3">
              <input value={editForm.title} onChange={(e) => setEditForm({ ...editForm, title: e.target.value })} className="input text-sm w-full" placeholder="Titre" />
              <textarea value={editForm.content} onChange={(e) => setEditForm({ ...editForm, content: e.target.value })} rows={4} className="input text-sm resize-none w-full" placeholder="Description *" required />
              <select value={editForm.category} onChange={(e) => setEditForm({ ...editForm, category: e.target.value })} className="input text-sm w-full">
                <option value="">Catégorie</option>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <div className="flex gap-2 justify-end">
                <button type="button" onClick={() => setEditPost(null)} className="btn-ghost text-sm">Annuler</button>
                <button type="submit" disabled={updating} className="btn-primary text-sm">
                  {updating ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Enregistrer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Resources Panel ──────────────────────────────────────────────────────────
const RESOURCE_TYPES = [
  { id: 'document', label: 'Document', icon: '📄' },
  { id: 'pdf', label: 'PDF', icon: '📕' },
  { id: 'video', label: 'Vidéo', icon: '🎬' },
  { id: 'audio', label: 'Audio', icon: '🎵' },
  { id: 'image', label: 'Image', icon: '🖼️' },
  { id: 'link', label: 'Lien', icon: '🔗' },
]
const RESOURCE_CATEGORIES = ['Général', 'Éducation', 'Sciences', 'Mathématiques', 'Langues', 'Technologie', 'Arts', 'Sport']

function ResourcesPanel() {
  const [resources, setResources] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [editId, setEditId] = useState(null)
  const [form, setForm] = useState({ title: '', description: '', type: 'document', category: 'Général', url: '', isPublic: true })
  const [file, setFile] = useState(null)
  const fileRef = useRef()

  const load = () => {
    setLoading(true)
    platformApi.getAllResources().then((r) => setResources(r.data || [])).finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [])

  const resetForm = () => {
    setForm({ title: '', description: '', type: 'document', category: 'Général', url: '', isPublic: true })
    setFile(null); setEditId(null); setShowForm(false)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      const fd = new FormData()
      Object.entries(form).forEach(([k, v]) => fd.append(k, v))
      if (file) fd.append('file', file)
      let r
      if (editId) r = await platformApi.updateResource(editId, fd)
      else r = await platformApi.createResource(fd)
      if (r.success) { load(); resetForm() } else alert(r.message || 'Erreur')
    } catch (err) { alert(err.message) }
    setSaving(false)
  }

  const handleEdit = (res) => {
    setForm({ title: res.title, description: res.description || '', type: res.type, category: res.category || 'Général', url: res.url || '', isPublic: res.isPublic })
    setEditId(res._id); setShowForm(true)
  }

  const handleDelete = async (id) => {
    if (!confirm('Supprimer cette ressource ?')) return
    await platformApi.deleteResource(id)
    setResources((p) => p.filter((x) => x._id !== id))
  }

  const TYPE_ICON = { document: '📄', pdf: '📕', video: '🎬', audio: '🎵', image: '🖼️', link: '🔗' }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-gray-900">Ressources pédagogiques</h3>
          <p className="text-xs text-gray-500 mt-0.5">Documents, PDF, vidéos et liens partagés publiquement</p>
        </div>
        <button onClick={() => { resetForm(); setShowForm(true) }} className="btn-primary text-sm flex items-center gap-1.5">
          <Plus size={14} /> Ajouter
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="bg-blue-50 border border-blue-200 rounded-xl p-5 space-y-3">
          <h4 className="text-sm font-bold text-gray-900">{editId ? 'Modifier' : 'Nouvelle'} ressource</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-gray-600 block mb-1">Titre *</label>
              <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="input text-sm w-full" placeholder="Ex: Guide de mathématiques CM2" />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Type</label>
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="input text-sm w-full">
                {RESOURCE_TYPES.map((t) => <option key={t.id} value={t.id}>{t.icon} {t.label}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Catégorie</label>
              <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="input text-sm w-full">
                {RESOURCE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-gray-600 block mb-1">Description</label>
              <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="input text-sm resize-none w-full" />
            </div>
            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-gray-600 block mb-1">Lien URL (ou uploader un fichier ci-dessous)</label>
              <input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} className="input text-sm w-full" placeholder="https://..." />
            </div>
            <div className="sm:col-span-2 flex items-center gap-3">
              <button type="button" onClick={() => fileRef.current?.click()} className="btn-ghost text-sm border border-dashed border-gray-300 flex-1 justify-center py-2">
                <FileText size={14} /> {file ? file.name : 'Uploader un fichier'}
              </button>
              <input ref={fileRef} type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
              <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                <input type="checkbox" checked={form.isPublic} onChange={(e) => setForm({ ...form, isPublic: e.target.checked })} className="rounded" />
                Visible publiquement
              </label>
            </div>
          </div>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={resetForm} className="btn-ghost text-sm">Annuler</button>
            <button type="submit" disabled={saving} className="btn-primary text-sm flex items-center gap-1.5">
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {editId ? 'Mettre à jour' : 'Créer'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="flex justify-center py-8"><Loader2 size={24} className="animate-spin text-blue-600" /></div>
      ) : resources.length === 0 ? (
        <p className="text-center text-sm text-gray-400 py-10">Aucune ressource ajoutée.</p>
      ) : (
        <div className="space-y-2">
          {resources.map((res) => (
            <div key={res._id} className={`bg-white border rounded-xl p-4 flex items-center gap-3 ${!res.isPublic ? 'opacity-60' : ''}`}>
              <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center flex-shrink-0 text-lg">
                {TYPE_ICON[res.type] || '📄'}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-gray-900 truncate">{res.title}</span>
                  {!res.isPublic && <span className="text-[10px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">Privé</span>}
                </div>
                <p className="text-xs text-gray-500">{res.category} · {res.type} · {res.downloads || 0} téléchargements</p>
                {res.description && <p className="text-xs text-gray-400 mt-0.5 line-clamp-1">{res.description}</p>}
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                {res.url && <a href={res.url} target="_blank" rel="noreferrer" className="p-1.5 text-green-500 hover:bg-green-50 rounded-lg"><Link size={14} /></a>}
                <button onClick={() => handleEdit(res)} className="p-1.5 text-blue-500 hover:bg-blue-50 rounded-lg"><Pencil size={14} /></button>
                <button onClick={() => handleDelete(res._id)} className="p-1.5 text-red-400 hover:bg-red-50 rounded-lg"><Trash2 size={14} /></button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── About Panel ────────────────────────────────────────────────────────────
function AboutPanel({ platformData, refresh }) {
  const [content, setContent] = useState(platformData?.about?.content || '')
  const [saving, setSaving] = useState(false)
  const [galleryFiles, setGalleryFiles] = useState([])
  const galleryRef = useRef()

  // Sync editor when platformData reloads
  useEffect(() => { setContent(platformData?.about?.content || '') }, [platformData?.about?.content])

  // Upload a single image and return URL (used by RichTextEditor)
  const uploadInlineImage = async (file) => {
    const r = await platformApi.uploadImages([file])
    return Array.isArray(r.data) ? r.data[0] : null
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      let images = platformData?.about?.images || []
      if (galleryFiles.length > 0) {
        const r = await platformApi.uploadImages(galleryFiles)
        if (Array.isArray(r.data)) images = [...images, ...r.data]
      }
      await platformApi.update({ about: { content, images } })
      setGalleryFiles([])
      refresh()
      alert('Contenu « À propos » enregistré ✅')
    } catch (err) { alert(err.message) }
    setSaving(false)
  }

  const removeGalleryImage = async (idx) => {
    if (!confirm('Retirer cette image de la galerie ?')) return
    const images = (platformData?.about?.images || []).filter((_, i) => i !== idx)
    await platformApi.update({ about: { content, images } })
    refresh()
  }

  return (
    <div className="bg-white border border-gray-100 rounded-xl p-5 space-y-4">
      <div>
        <h3 className="text-sm font-bold text-gray-900">Contenu « À propos »</h3>
        <p className="text-xs text-gray-500 mt-0.5">Utilisez la barre d'outils pour mettre en forme le texte et insérer des images directement dans le contenu.</p>
      </div>

      <RichTextEditor
        value={content}
        onChange={setContent}
        onUploadImage={uploadInlineImage}
        placeholder="Rédigez la présentation de la plateforme… utilisez la barre pour le formatage et l'insertion d'images."
        minHeight={320}
      />

      {/* Optional gallery (kept for backward compatibility) */}
      <div className="border-t border-gray-100 pt-4">
        <p className="text-xs font-semibold text-gray-700 mb-2">Galerie d'images (optionnelle)</p>
        <div className="flex items-center gap-3 flex-wrap">
          <button type="button" onClick={() => galleryRef.current?.click()} className="btn-ghost text-sm border border-gray-200">
            <Image size={14} /> Ajouter à la galerie
          </button>
          <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden"
            onChange={(e) => setGalleryFiles(Array.from(e.target.files))} />
          {galleryFiles.length > 0 && <span className="text-xs text-gray-500">{galleryFiles.length} fichier(s) en attente d'enregistrement</span>}
        </div>
        {platformData?.about?.images?.length > 0 && (
          <div className="flex gap-2 flex-wrap mt-3">
            {platformData.about.images.map((img, i) => (
              <div key={i} className="relative group">
                <img src={img} className="w-24 h-20 rounded-lg object-cover border border-gray-200" alt="" />
                <button onClick={() => removeGalleryImage(i)} className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full w-5 h-5 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity" title="Retirer">
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <button onClick={handleSave} disabled={saving} className="btn-primary text-sm">
        {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Enregistrer
      </button>
    </div>
  )
}

// ─── Contacts Panel & Messages Inbox ─────────────────────────────────────────
function ContactsPanel({ platformData, refresh }) {
  const [contacts, setContacts] = useState(platformData?.contacts || [])
  const [notificationEmail, setNotificationEmail] = useState(
    platformData?.contactNotificationEmail || 'royalkatdcameroun@gmail.com'
  )
  const [saving, setSaving] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState('')
  const [help, setHelp] = useState(platformData?.help || { support: '', faq: '', privacy: '', terms: '' })

  // Messages inbox state
  const [messages, setMessages] = useState([])
  const [totalMessages, setTotalMessages] = useState(0)
  const [unreadCount, setUnreadCount] = useState(0)
  const [loadingMessages, setLoadingMessages] = useState(true)
  const [selectedMessage, setSelectedMessage] = useState(null)
  const [msgActionId, setMsgActionId] = useState(null)

  useEffect(() => {
    setContacts(platformData?.contacts || [])
    setNotificationEmail(platformData?.contactNotificationEmail || 'royalkatdcameroun@gmail.com')
    setHelp(platformData?.help || { support: '', faq: '', privacy: '', terms: '' })
  }, [platformData])

  const fetchMessages = async () => {
    setLoadingMessages(true)
    try {
      const res = await platformApi.getContactMessages()
      setMessages(res.messages || [])
      setTotalMessages(res.total || 0)
      setUnreadCount(res.unread || 0)
    } catch (err) {
      console.error('[Inbox Error]:', err)
    } finally {
      setLoadingMessages(false)
    }
  }

  useEffect(() => {
    fetchMessages()
  }, [])

  const addContact = () => setContacts([...contacts, { type: 'phone', label: '', value: '' }])
  const removeContact = (i) => setContacts(contacts.filter((_, idx) => idx !== i))
  const updateContact = (i, key, val) => {
    const c = [...contacts]
    c[i] = { ...c[i], [key]: val }
    setContacts(c)
  }

  const handleSaveConfig = async () => {
    setSaving(true)
    setSaveSuccess('')
    try {
      await platformApi.update({
        contacts,
        help,
        contactNotificationEmail: notificationEmail.trim() || 'royalkatdcameroun@gmail.com',
      })
      cache.invalidate('/platform')
      refresh()
      setSaveSuccess('Configuration des contacts enregistrée avec succès !')
      setTimeout(() => setSaveSuccess(''), 5000)
    } catch (err) {
      alert(err.message || 'Erreur lors de la sauvegarde')
    } finally {
      setSaving(false)
    }
  }

  const handleToggleRead = async (msg) => {
    setMsgActionId(msg._id)
    try {
      await platformApi.markContactMessageRead(msg._id)
      setMessages((prev) =>
        prev.map((m) => (m._id === msg._id ? { ...m, read: !m.read } : m))
      )
      setUnreadCount((c) => Math.max(0, msg.read ? c + 1 : c - 1))
      if (selectedMessage && selectedMessage._id === msg._id) {
        setSelectedMessage({ ...selectedMessage, read: !selectedMessage.read })
      }
    } catch (err) {
      alert(err.message)
    } finally {
      setMsgActionId(null)
    }
  }

  const handleDeleteMessage = async (id) => {
    if (!confirm('Voulez-vous vraiment supprimer ce message ?')) return
    setMsgActionId(id)
    try {
      await platformApi.deleteContactMessage(id)
      setMessages((prev) => prev.filter((m) => m._id !== id))
      setTotalMessages((t) => Math.max(0, t - 1))
      if (selectedMessage && selectedMessage._id === id) {
        setSelectedMessage(null)
      }
    } catch (err) {
      alert(err.message)
    } finally {
      setMsgActionId(null)
    }
  }

  const openMessage = async (msg) => {
    setSelectedMessage(msg)
    if (!msg.read) {
      try {
        await platformApi.markContactMessageRead(msg._id)
        setMessages((prev) =>
          prev.map((m) => (m._id === msg._id ? { ...m, read: true } : m))
        )
        setUnreadCount((c) => Math.max(0, c - 1))
      } catch (_) {}
    }
  }

  return (
    <div className="space-y-6">
      {/* ── Coordonnées & Email de notification ── */}
      <div className="bg-white border border-gray-100 rounded-xl p-5 space-y-4">
        <div>
          <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
            <Mail size={16} className="text-blue-600" /> Email de réception des messages
          </h3>
          <p className="text-xs text-gray-500 mt-1">
            Les messages soumis via le formulaire de contact du site seront automatiquement envoyés par email à cette adresse.
          </p>
        </div>

        <div className="max-w-md">
          <label className="text-xs font-semibold text-gray-700 block mb-1">
            Adresse email destinataire des formulaires
          </label>
          <input
            type="email"
            value={notificationEmail}
            onChange={(e) => setNotificationEmail(e.target.value)}
            className="input text-sm w-full"
            placeholder="royalkatdcameroun@gmail.com"
          />
          <p className="text-[11px] text-gray-400 mt-1">
            Défaut : <span className="font-mono">royalkatdcameroun@gmail.com</span>. L'envoi est assuré par l'infrastructure SMTP professionnelle.
          </p>
        </div>

        <div className="border-t border-gray-100 pt-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h4 className="text-sm font-bold text-gray-900">Coordonnées affichées sur le site</h4>
              <p className="text-xs text-gray-500">Boutons cliquables affichés sur la page d'accueil (WhatsApp, téléphone, email).</p>
            </div>
            <button onClick={addContact} className="btn-ghost text-xs border border-gray-200">
              <Plus size={13} /> Ajouter un contact
            </button>
          </div>

          <div className="space-y-2">
            {contacts.map((c, i) => (
              <div key={i} className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-center bg-gray-50/60 p-2.5 rounded-lg border border-gray-100">
                <select value={c.type} onChange={(e) => updateContact(i, 'type', e.target.value)} className="input text-xs">
                  <option value="phone">Téléphone</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                </select>
                <input value={c.label} onChange={(e) => updateContact(i, 'label', e.target.value)} className="input text-xs" placeholder="Libellé (ex: Support WhatsApp)" />
                <div className="flex gap-1">
                  <input value={c.value} onChange={(e) => updateContact(i, 'value', e.target.value)} className="input text-xs flex-1" placeholder="+237 6..." />
                  <button onClick={() => removeContact(i)} className="text-red-400 hover:text-red-600 p-1.5 rounded hover:bg-red-50">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {saveSuccess && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-lg p-2.5 flex items-center gap-2">
            <CheckCircle size={14} className="text-emerald-600" />
            <span>{saveSuccess}</span>
          </div>
        )}

        <div className="pt-2">
          <button onClick={handleSaveConfig} disabled={saving} className="btn-primary text-sm flex items-center gap-2">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            Enregistrer les coordonnées & l'email
          </button>
        </div>
      </div>

      {/* ── Boîte de réception des messages de contact ── */}
      <div className="bg-white border border-gray-100 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
              <Inbox size={18} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-gray-900 flex items-center gap-2">
                Messages de contact reçus
                {unreadCount > 0 && (
                  <span className="bg-blue-600 text-white text-[11px] font-bold px-2 py-0.5 rounded-full">
                    {unreadCount} non lu{unreadCount > 1 ? 's' : ''}
                  </span>
                )}
              </h3>
              <p className="text-xs text-gray-500">
                Total de {totalMessages} message{totalMessages > 1 ? 's' : ''} reçu{totalMessages > 1 ? 's' : ''} depuis le site.
              </p>
            </div>
          </div>
          <button
            onClick={fetchMessages}
            disabled={loadingMessages}
            className="btn-ghost text-xs border border-gray-200"
          >
            {loadingMessages ? <Loader2 size={12} className="animate-spin" /> : 'Actualiser'}
          </button>
        </div>

        {loadingMessages ? (
          <div className="py-10 text-center">
            <Loader2 size={24} className="animate-spin text-blue-600 mx-auto mb-2" />
            <p className="text-xs text-gray-400">Chargement de la boîte de réception...</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="py-12 text-center bg-gray-50/50 rounded-xl border border-dashed border-gray-200">
            <Mail size={32} className="text-gray-300 mx-auto mb-2" />
            <p className="text-sm font-medium text-gray-700">Aucun message pour le moment</p>
            <p className="text-xs text-gray-400 mt-1">Les messages soumis par les visiteurs apparaîtront ici.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-gray-200 text-gray-500 font-semibold bg-gray-50/70">
                  <th className="py-2.5 px-3">Statut</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Expéditeur</th>
                  <th className="py-2.5 px-3">Sujet & Aperçu</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {messages.map((m) => (
                  <tr
                    key={m._id}
                    className={`hover:bg-blue-50/40 transition-colors ${
                      !m.read ? 'bg-blue-50/20 font-semibold' : ''
                    }`}
                  >
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-block w-2.5 h-2.5 rounded-full ${
                          m.read ? 'bg-gray-300' : 'bg-blue-600 animate-pulse'
                        }`}
                        title={m.read ? 'Message lu' : 'Nouveau message non lu'}
                      />
                    </td>
                    <td className="py-2.5 px-3 text-gray-500 whitespace-nowrap">
                      {new Date(m.createdAt).toLocaleDateString('fr-FR', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="text-gray-900 font-medium">{m.name}</div>
                      <div className="text-gray-500 text-[11px]">{m.email}</div>
                      {m.phone && <div className="text-gray-400 text-[10px]">{m.phone}</div>}
                    </td>
                    <td className="py-2.5 px-3 max-w-xs">
                      <div className="text-gray-900 truncate">{m.subject || 'Sans objet'}</div>
                      <p className="text-gray-500 text-[11px] truncate font-normal">{m.message}</p>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => openMessage(m)}
                          className="px-2 py-1 bg-blue-50 text-blue-700 hover:bg-blue-100 rounded text-[11px] font-medium"
                        >
                          Lire
                        </button>
                        <a
                          href={`mailto:${m.email}?subject=${encodeURIComponent(
                            `Re: ${m.subject || 'Votre message à KATD-SCHÜLE'}`
                          )}`}
                          className="p-1 text-gray-500 hover:text-blue-600 rounded hover:bg-gray-100"
                          title="Répondre par email"
                        >
                          <Send size={13} />
                        </a>
                        <button
                          onClick={() => handleToggleRead(m)}
                          disabled={msgActionId === m._id}
                          className="p-1 text-gray-400 hover:text-gray-700 rounded hover:bg-gray-100"
                          title={m.read ? 'Marquer comme non lu' : 'Marquer comme lu'}
                        >
                          <Clock size={13} />
                        </button>
                        <button
                          onClick={() => handleDeleteMessage(m._id)}
                          disabled={msgActionId === m._id}
                          className="p-1 text-red-400 hover:text-red-600 rounded hover:bg-red-50"
                          title="Supprimer"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Modal lecture message ── */}
      {selectedMessage && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-gray-100 pb-3">
              <div>
                <span className="text-[11px] bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full font-semibold">
                  Message de contact
                </span>
                <h3 className="text-base font-bold text-gray-900 mt-1">
                  {selectedMessage.subject || 'Message sans objet'}
                </h3>
                <p className="text-xs text-gray-400">
                  Reçu le {new Date(selectedMessage.createdAt).toLocaleString('fr-FR')}
                </p>
              </div>
              <button
                onClick={() => setSelectedMessage(null)}
                className="p-1.5 hover:bg-gray-100 rounded-lg text-gray-400 hover:text-gray-600"
              >
                <X size={18} />
              </button>
            </div>

            <div className="bg-gray-50 rounded-xl p-3.5 space-y-1.5 text-xs text-gray-700">
              <div className="flex justify-between">
                <span className="text-gray-400">Expéditeur :</span>
                <span className="font-semibold text-gray-900">{selectedMessage.name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Email :</span>
                <a href={`mailto:${selectedMessage.email}`} className="text-blue-600 hover:underline">
                  {selectedMessage.email}
                </a>
              </div>
              {selectedMessage.phone && (
                <div className="flex justify-between">
                  <span className="text-gray-400">Téléphone :</span>
                  <a href={`tel:${selectedMessage.phone}`} className="text-gray-900">
                    {selectedMessage.phone}
                  </a>
                </div>
              )}
            </div>

            <div className="bg-white border border-gray-200 rounded-xl p-4 max-h-60 overflow-y-auto">
              <p className="text-xs sm:text-sm text-gray-800 leading-relaxed whitespace-pre-wrap">
                {selectedMessage.message}
              </p>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-gray-100">
              <button
                onClick={() => handleDeleteMessage(selectedMessage._id)}
                className="text-xs text-red-500 hover:text-red-700 flex items-center gap-1"
              >
                <Trash2 size={13} /> Supprimer ce message
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setSelectedMessage(null)}
                  className="btn-ghost text-xs"
                >
                  Fermer
                </button>
                <a
                  href={`mailto:${selectedMessage.email}?subject=${encodeURIComponent(
                    `Re: ${selectedMessage.subject || 'Votre message à KATD-SCHÜLE'}`
                  )}`}
                  className="btn-primary text-xs flex items-center gap-1.5"
                >
                  <Send size={13} /> Répondre par email
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Donations Panel ──────────────────────────────────────────────────────────
function DonationsPanel({ platformData, refresh }) {
  const [accounts, setAccounts] = useState(platformData?.donationAccounts || [])
  const [desc, setDesc] = useState(platformData?.donationDescription || '')
  const [saving, setSaving] = useState(false)

  const addAccount = () => setAccounts([...accounts, { accountName: '', accountNumber: '', bankName: '' }])
  const removeAccount = (i) => setAccounts(accounts.filter((_, idx) => idx !== i))
  const updateAccount = (i, key, val) => {
    const a = [...accounts]
    a[i] = { ...a[i], [key]: val }
    setAccounts(a)
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await platformApi.update({ donationAccounts: accounts, donationDescription: desc })
      refresh()
    } catch (err) { alert(err.message) }
    setSaving(false)
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-gray-100 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-gray-900">Comptes de donation</h3>
          <button onClick={addAccount} className="btn-ghost text-sm border border-gray-200">
            <Plus size={13} /> Ajouter
          </button>
        </div>
        {accounts.map((a, i) => (
          <div key={i} className="grid grid-cols-3 gap-2 items-center">
            <input value={a.accountName} onChange={(e) => updateAccount(i, 'accountName', e.target.value)} className="input text-sm" placeholder="Nom du compte" />
            <input value={a.bankName} onChange={(e) => updateAccount(i, 'bankName', e.target.value)} className="input text-sm" placeholder="Banque / Mobile Money" />
            <div className="flex gap-1">
              <input value={a.accountNumber} onChange={(e) => updateAccount(i, 'accountNumber', e.target.value)} className="input text-sm flex-1" placeholder="Numéro" />
              <button onClick={() => removeAccount(i)} className="text-red-400 hover:text-red-600 p-1"><Trash2 size={14} /></button>
            </div>
          </div>
        ))}

        <div>
          <label className="text-xs font-medium text-gray-700 mb-1 block">Message de description</label>
          <textarea
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            rows={3}
            className="input text-sm resize-none w-full"
            placeholder="Explication pour les donateurs..."
          />
        </div>
      </div>

      <button onClick={handleSave} disabled={saving} className="btn-primary text-sm">
        {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Sauvegarder
      </button>
    </div>
  )
}

// ─── Experiences Panel ────────────────────────────────────────────────────────
function ExperiencesPanel() {
  const [list, setList] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    platformApi.getAllExperiences().then((r) => setList(r.data || [])).finally(() => setLoading(false))
  }, [])

  const approve = async (id) => {
    await platformApi.approveExperience(id)
    setList((p) => p.map((x) => x._id === id ? { ...x, isApproved: true } : x))
  }
  const remove = async (id) => {
    if (!confirm('Supprimer ce témoignage ?')) return
    await platformApi.deleteExperience(id)
    setList((p) => p.filter((x) => x._id !== id))
  }

  if (loading) return <div className="text-center py-8"><Loader2 size={24} className="animate-spin text-blue-600 mx-auto" /></div>

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-bold text-gray-900">Témoignages ({list.length})</h3>
      {list.length === 0 ? (
        <p className="text-sm text-gray-400 text-center py-8">Aucun témoignage soumis</p>
      ) : (
        list.map((exp) => (
          <div key={exp._id} className={`bg-white border rounded-xl p-4 ${exp.isApproved ? 'border-green-200' : 'border-gray-100'}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-sm font-semibold text-gray-900">{exp.authorName}</span>
                  <span className="text-[10px] text-yellow-500">{'★'.repeat(exp.rating)}</span>
                  {exp.isApproved
                    ? <span className="text-[10px] text-green-600 bg-green-50 px-2 py-0.5 rounded-full">Approuvé</span>
                    : <span className="text-[10px] text-orange-600 bg-orange-50 px-2 py-0.5 rounded-full">En attente</span>}
                </div>
                <p className="text-xs text-gray-600 line-clamp-2">{exp.content}</p>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                {!exp.isApproved && (
                  <button onClick={() => approve(exp._id)} title="Approuver" className="text-green-500 hover:text-green-700 p-1">
                    <CheckCircle size={16} />
                  </button>
                )}
                <button onClick={() => remove(exp._id)} title="Supprimer" className="text-red-400 hover:text-red-600 p-1">
                  <XCircle size={16} />
                </button>
              </div>
            </div>
          </div>
        ))
      )}
    </div>
  )
}

// ─── Payment Methods Panel ───────────────────────────────────────────────────
function PaymentsPanel() {
  const [methods, setMethods] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ name: '', type: 'mobile_money', accountNumber: '', accountName: '', instructions: '', sortOrder: 0 })
  const [editId, setEditId] = useState(null)

  const load = () => {
    setLoading(true)
    platformApi.getAllPaymentMethods().then((r) => setMethods(r.data || [])).finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [])

  const resetForm = () => {
    setForm({ name: '', type: 'mobile_money', accountNumber: '', accountName: '', instructions: '', sortOrder: 0 })
    setEditId(null)
    setShowForm(false)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      if (editId) {
        await platformApi.updatePaymentMethod(editId, form)
      } else {
        await platformApi.createPaymentMethod(form)
      }
      load()
      resetForm()
    } catch (err) { alert(err.message) }
    setSaving(false)
  }

  const handleEdit = (m) => {
    setForm({ name: m.name, type: m.type, accountNumber: m.accountNumber, accountName: m.accountName, instructions: m.instructions, sortOrder: m.sortOrder || 0 })
    setEditId(m._id)
    setShowForm(true)
  }

  const toggleActive = async (m) => {
    await platformApi.updatePaymentMethod(m._id, { isActive: !m.isActive })
    load()
  }

  const remove = async (id) => {
    if (!window.confirm('Supprimer ce moyen de paiement ?')) return
    await platformApi.deletePaymentMethod(id)
    load()
  }

  const TYPE_LABELS = { mobile_money: 'Mobile Money', bank: 'Virement bancaire', cash: 'Espèces', other: 'Autre' }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-gray-900">Moyens de paiement</h3>
          <p className="text-xs text-gray-500 mt-0.5">Ces méthodes sont automatiquement affichées dans les formulaires d'inscription</p>
        </div>
        <button onClick={() => { resetForm(); setShowForm(true) }} className="btn-primary text-sm flex items-center gap-1.5">
          <Plus size={14} /> Ajouter
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="bg-blue-50 border border-blue-200 rounded-xl p-5 space-y-3">
          <h4 className="text-sm font-bold text-gray-900">{editId ? 'Modifier' : 'Nouveau'} moyen de paiement</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Nom *</label>
              <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="input text-sm w-full" placeholder="ex: MTN Mobile Money" />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Type</label>
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className="input text-sm w-full">
                <option value="mobile_money">Mobile Money</option>
                <option value="bank">Virement bancaire</option>
                <option value="cash">Espèces</option>
                <option value="other">Autre</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Numéro / IBAN</label>
              <input value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value })} className="input text-sm w-full" placeholder="ex: 6 99 00 00 00" />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Nom du compte</label>
              <input value={form.accountName} onChange={(e) => setForm({ ...form, accountName: e.target.value })} className="input text-sm w-full" placeholder="ex: KATD-SCHÜLE" />
            </div>
          </div>
          <div>
            <label className="text-xs font-medium text-gray-600 block mb-1">Instructions de paiement</label>
            <textarea rows={2} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} className="input text-sm resize-none w-full" placeholder="Instructions affichées aux utilisateurs..." />
          </div>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={resetForm} className="btn-ghost text-sm">Annuler</button>
            <button type="submit" disabled={saving} className="btn-primary text-sm flex items-center gap-1.5">
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {editId ? 'Mettre à jour' : 'Créer'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="flex justify-center py-8"><Loader2 size={24} className="animate-spin text-blue-600" /></div>
      ) : methods.length === 0 ? (
        <p className="text-center text-sm text-gray-400 py-10">Aucun moyen de paiement configuré.</p>
      ) : (
        <div className="space-y-2">
          {methods.map((m) => (
            <div key={m._id} className={`bg-white border rounded-xl p-4 flex items-center gap-3 ${!m.isActive ? 'opacity-50' : ''}`}>
              <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${
                m.type === 'mobile_money' ? 'bg-yellow-100 text-yellow-700' :
                m.type === 'bank' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'
              }`}>
                <CreditCard size={16} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-gray-900">{m.name}</span>
                  <span className="text-[10px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">{TYPE_LABELS[m.type] || m.type}</span>
                  {!m.isActive && <span className="text-[10px] bg-red-50 text-red-500 px-2 py-0.5 rounded-full">Inactif</span>}
                </div>
                {m.accountNumber && <p className="text-xs text-gray-500 mt-0.5">{m.accountName} · {m.accountNumber}</p>}
                {m.instructions && <p className="text-xs text-gray-400 mt-0.5 line-clamp-1">{m.instructions}</p>}
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button onClick={() => toggleActive(m)} title={m.isActive ? 'Désactiver' : 'Activer'} className={`p-1.5 rounded-lg transition-colors ${m.isActive ? 'text-green-500 hover:bg-green-50' : 'text-gray-400 hover:bg-gray-50'}`}>
                  <CheckCircle size={15} />
                </button>
                <button onClick={() => handleEdit(m)} className="p-1.5 text-blue-500 hover:bg-blue-50 rounded-lg transition-colors">
                  <Save size={15} />
                </button>
                <button onClick={() => remove(m._id)} className="p-1.5 text-red-400 hover:bg-red-50 rounded-lg transition-colors">
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Plans Panel ─────────────────────────────────────────────────────
const CYCLES = ['Maternelle', 'Primaire', 'Secondaire']
const CYCLE_COLORS = { Maternelle: 'bg-orange-100 text-orange-700', Primaire: 'bg-blue-100 text-blue-700', Secondaire: 'bg-emerald-100 text-emerald-700' }
const DEFAULT_FEATURES = ['Gestion des élèves', 'Notes & Bulletins', 'Présence', 'Messagerie', 'Page publique']

function PlansPanel() {
  const [plans, setPlans] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [editId, setEditId] = useState(null)
  const [form, setForm] = useState({ cycle: 'Primaire', name: '', quarterlyPrice: '', annualPrice: '', features: DEFAULT_FEATURES.join('\n'), isActive: true })

  const load = () => {
    setLoading(true)
    plansApi.listAll().then((r) => setPlans(r.data || [])).finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [])

  const resetForm = () => {
    setForm({ cycle: 'Primaire', name: '', quarterlyPrice: '', annualPrice: '', features: DEFAULT_FEATURES.join('\n'), isActive: true })
    setEditId(null)
    setShowForm(false)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      const payload = {
        ...form,
        quarterlyPrice: Number(form.quarterlyPrice),
        annualPrice: Number(form.annualPrice),
        features: form.features.split('\n').map((s) => s.trim()).filter(Boolean),
      }
      if (editId) { await plansApi.update(editId, payload) }
      else { await plansApi.create(payload) }
      load()
      resetForm()
    } catch (err) { alert(err.message) }
    setSaving(false)
  }

  const handleEdit = (p) => {
    setForm({
      cycle: p.cycle, name: p.name,
      quarterlyPrice: p.quarterlyPrice, annualPrice: p.annualPrice,
      features: (p.features || []).join('\n'), isActive: p.isActive,
    })
    setEditId(p._id)
    setShowForm(true)
  }

  const remove = async (id) => {
    if (!window.confirm('Supprimer ce plan ?')) return
    await plansApi.remove(id)
    load()
  }

  const toggle = async (p) => {
    await plansApi.update(p._id, { isActive: !p.isActive })
    load()
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-gray-900">Plans tarifaires</h3>
          <p className="text-xs text-gray-500 mt-0.5">Ces plans sont affichés sur la page d'accueil et dans le formulaire de souscription</p>
        </div>
        <button onClick={() => { resetForm(); setShowForm(true) }} className="btn-primary text-sm flex items-center gap-1.5">
          <Plus size={14} /> Nouveau plan
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="bg-blue-50 border border-blue-200 rounded-xl p-5 space-y-3">
          <h4 className="text-sm font-bold text-gray-900">{editId ? 'Modifier' : 'Nouveau'} plan</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Cycle *</label>
              <select required value={form.cycle} onChange={(e) => setForm({ ...form, cycle: e.target.value })} className="input text-sm w-full">
                {CYCLES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Nom du plan *</label>
              <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="input text-sm w-full" placeholder="Ex: Standard" />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Prix trimestriel (F CFA) *</label>
              <input required type="number" min="0" value={form.quarterlyPrice} onChange={(e) => setForm({ ...form, quarterlyPrice: e.target.value })} className="input text-sm w-full" placeholder="Ex: 30000" />
            </div>
            <div>
              <label className="text-xs font-medium text-gray-600 block mb-1">Prix annuel (F CFA) *</label>
              <input required type="number" min="0" value={form.annualPrice} onChange={(e) => setForm({ ...form, annualPrice: e.target.value })} className="input text-sm w-full" placeholder="Ex: 100000" />
            </div>
          </div>
          <div>
            <label className="text-xs font-medium text-gray-600 block mb-1">Fonctionnalités incluses <span className="text-gray-400 font-normal">(une par ligne)</span></label>
            <textarea rows={5} value={form.features} onChange={(e) => setForm({ ...form, features: e.target.value })} className="input text-sm resize-none w-full font-mono" placeholder="Gestion des élèves&#10;Notes & Bulletins&#10;..." />
          </div>
          <div className="flex items-center gap-2">
            <input type="checkbox" id="planActive" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
            <label htmlFor="planActive" className="text-xs text-gray-600">Plan actif (visible publiquement)</label>
          </div>
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={resetForm} className="btn-ghost text-sm">Annuler</button>
            <button type="submit" disabled={saving} className="btn-primary text-sm flex items-center gap-1.5">
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {editId ? 'Mettre à jour' : 'Créer'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="flex justify-center py-8"><Loader2 size={24} className="animate-spin text-blue-600" /></div>
      ) : plans.length === 0 ? (
        <p className="text-center text-sm text-gray-400 py-10">Aucun plan créé.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {plans.map((p) => (
            <div key={p._id} className={`bg-white border rounded-xl p-4 space-y-2 ${!p.isActive ? 'opacity-50' : ''}`}>
              <div className="flex items-center justify-between">
                <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${CYCLE_COLORS[p.cycle] || 'bg-gray-100 text-gray-600'}`}>{p.cycle}</span>
                {!p.isActive && <span className="text-[10px] bg-red-50 text-red-500 border border-red-100 px-2 py-0.5 rounded-full">Inactif</span>}
              </div>
              <div>
                <p className="text-sm font-bold text-gray-900">{p.name}</p>
                <p className="text-xs text-gray-500">{p.quarterlyPrice?.toLocaleString()} F / trim · {p.annualPrice?.toLocaleString()} F / an</p>
              </div>
              {p.features?.length > 0 && (
                <ul className="space-y-0.5">
                  {p.features.slice(0, 3).map((f) => <li key={f} className="text-xs text-gray-500 flex items-center gap-1"><span className="text-green-500">✓</span>{f}</li>)}
                  {p.features.length > 3 && <li className="text-xs text-gray-400">+{p.features.length - 3} autres...</li>}
                </ul>
              )}
              <div className="flex items-center gap-1 pt-2 border-t border-gray-100">
                <button onClick={() => toggle(p)} title={p.isActive ? 'Désactiver' : 'Activer'} className={`p-1.5 rounded-lg ${p.isActive ? 'text-green-500 hover:bg-green-50' : 'text-gray-400 hover:bg-gray-50'}`}><CheckCircle size={14} /></button>
                <button onClick={() => handleEdit(p)} className="p-1.5 text-blue-500 hover:bg-blue-50 rounded-lg"><Save size={14} /></button>
                <button onClick={() => remove(p._id)} className="p-1.5 text-red-400 hover:bg-red-50 rounded-lg ml-auto"><Trash2 size={14} /></button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────
// ─── WhatsApp Panel ──────────────────────────────────────────────────────────
const WA_FIELDS = [
  { key: 'directeur', label: 'Dashboard Directeur' },
  { key: 'enseignant', label: 'Dashboard Enseignant' },
  { key: 'parent', label: 'Dashboard Parent' },
  { key: 'eleve', label: 'Dashboard Élève' },
  { key: 'utilisateur', label: 'Dashboard Utilisateur (/u)' },
  { key: 'accueil', label: "Page d'accueil (public)" },
]

function WhatsAppPanel({ platformData, refresh }) {
  const [links, setLinks] = useState(platformData?.whatsappLinks || {})
  const [saving, setSaving] = useState(false)

  useEffect(() => { setLinks(platformData?.whatsappLinks || {}) }, [platformData?.whatsappLinks])

  const save = async () => {
    setSaving(true)
    try {
      await platformApi.update({ whatsappLinks: links })
      cache.invalidate('/platform')
      refresh()
      alert('Liens WhatsApp enregistrés ✅')
    } catch (err) { alert(err.message) }
    setSaving(false)
  }

  return (
    <div className="bg-white border border-gray-100 rounded-xl p-5 space-y-4 max-w-xl">
      <div>
        <h3 className="text-sm font-bold text-gray-900">Boutons WhatsApp</h3>
        <p className="text-xs text-gray-500 mt-0.5">Un lien par dashboard + un pour la page d'accueil. Numéro (ex. 237690000000) ou lien wa.me complet. Laissez vide pour masquer le bouton.</p>
      </div>
      {WA_FIELDS.map((f) => (
        <div key={f.key}>
          <label className="text-xs font-medium text-gray-600 block mb-1">{f.label}</label>
          <div className="relative">
            <MessageCircle size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-green-500" />
            <input
              value={links[f.key] || ''}
              onChange={(e) => setLinks({ ...links, [f.key]: e.target.value })}
              className="input text-sm w-full pl-9"
              placeholder="237690000000 ou https://wa.me/237690000000"
            />
          </div>
        </div>
      ))}
      <div className="pt-2">
        <button onClick={save} disabled={saving} className="btn-primary text-sm">
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Enregistrer
        </button>
      </div>
    </div>
  )
}

// ─── News / Démos Panel (vidéos de démonstration + PDF) ──────────────────────
const NEWS_TYPES = [
  { id: 'video', label: 'Vidéo', accept: 'video/*' },
  { id: 'pdf', label: 'PDF', accept: '.pdf' },
  { id: 'image', label: 'Image', accept: 'image/*' },
  { id: 'link', label: 'Lien', accept: '' },
]

function NewsDemoPanel() {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [type, setType] = useState('video')
  const [category, setCategory] = useState('demo')
  const [form, setForm] = useState({ title: '', description: '', link: '' })
  const [media, setMedia] = useState(null)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef()

  const load = async () => {
    setLoading(true)
    try { const r = await newsApi.adminList(); setItems(r.data || []) } catch (_) {}
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  const pickMedia = async (e) => {
    const f = e.target.files?.[0] || null
    if (f && type === 'video') {
      try { await assertVideoWithinLimit(f) } catch (err) { alert(err.message); e.target.value = ''; return }
    }
    setMedia(f)
  }

  const submit = async (e) => {
    e.preventDefault()
    if (!form.title.trim()) return alert('Le titre est requis.')
    if (type !== 'link' && !media) return alert('Veuillez sélectionner un fichier.')
    setSaving(true)
    try {
      await newsApi.adminCreate({ title: form.title, description: form.description, type, category, link: form.link, media })
      setForm({ title: '', description: '', link: '' }); setMedia(null)
      if (fileRef.current) fileRef.current.value = ''
      load()
    } catch (err) { alert(err.message) }
    setSaving(false)
  }

  const remove = async (id) => {
    if (!confirm('Supprimer ce contenu ?')) return
    try { await newsApi.adminRemove(id); load() } catch (err) { alert(err.message) }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      <form onSubmit={submit} className="bg-white border border-gray-100 rounded-xl p-5 space-y-3">
        <div>
          <h3 className="text-sm font-bold text-gray-900">Publier une démo / news / publicité</h3>
          <p className="text-xs text-gray-500 mt-0.5">Vidéos de démonstration, publicités, PDF ou images — visibles dans le bouton News de tous les dashboards et de l'accueil.</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setCategory('demo')}
            className={`text-xs py-2 rounded-lg border transition-colors ${category === 'demo' ? 'bg-indigo-50 border-indigo-300 text-indigo-700 font-semibold' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}>
            Démo / Actualité
          </button>
          <button type="button" onClick={() => setCategory('pub')}
            className={`text-xs py-2 rounded-lg border transition-colors ${category === 'pub' ? 'bg-amber-50 border-amber-300 text-amber-700 font-semibold' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}>
            🎬 Vidéo publicitaire
          </button>
        </div>
        <div className="grid grid-cols-4 gap-2">
          {NEWS_TYPES.map((t) => (
            <button key={t.id} type="button" onClick={() => { setType(t.id); setMedia(null) }}
              className={`text-xs py-2 rounded-lg border transition-colors ${type === t.id ? 'bg-rose-50 border-rose-300 text-rose-700 font-semibold' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}>
              {t.label}
            </button>
          ))}
        </div>
        <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Titre" className="input text-sm w-full" />
        <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Description (optionnel)" rows={2} className="input text-sm w-full" />
        {type === 'link' ? (
          <input value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value })} placeholder="https://..." className="input text-sm w-full" />
        ) : (
          <label className="flex items-center gap-2 px-3 py-2 border border-dashed border-gray-300 rounded-lg cursor-pointer hover:bg-gray-50 text-sm text-gray-500">
            <Film size={15} /> <span className="truncate">{media ? media.name : `Choisir un fichier (${type})`}</span>
            <input ref={fileRef} type="file" accept={NEWS_TYPES.find((t) => t.id === type)?.accept} className="hidden" onChange={pickMedia} />
          </label>
        )}
        {type === 'video' && <p className="text-[11px] text-gray-400">Vidéo de 30 minutes maximum.</p>}
        <button type="submit" disabled={saving} className="btn-primary text-sm w-full justify-center">
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Publier
        </button>
      </form>

      <div className="space-y-2">
        {loading ? (
          <div className="text-center py-8"><Loader2 size={22} className="animate-spin text-blue-600 mx-auto" /></div>
        ) : items.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-8">Aucun contenu publié.</p>
        ) : items.map((it) => (
          <div key={it._id} className="bg-white border border-gray-100 rounded-xl p-3 flex items-center gap-3">
            <span className="w-10 h-10 rounded-lg bg-rose-50 flex items-center justify-center text-rose-600 flex-shrink-0">
              {it.type === 'pdf' ? <FileText size={18} /> : it.type === 'image' ? <Image size={18} /> : it.type === 'link' ? <Link size={18} /> : <Film size={18} />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-gray-800 truncate">{it.title}</p>
              <p className="text-xs text-gray-400 capitalize">
                {it.type}
                {it.category === 'pub' && <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-amber-50 text-amber-600 text-[10px] font-medium not-capitalize">Publicité</span>}
              </p>
            </div>
            <button onClick={() => remove(it._id)} className="p-2 text-red-400 hover:bg-red-50 rounded-lg"><Trash2 size={15} /></button>
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Clés API Ikeepay Panel ──────────────────────────────────────────────────
// Gère la clé API Ikeepay + le secret de webhook par environnement (test/live).
// L'opérateur Mobile Money (MTN / Orange / Wave / Moov…) est choisi automatiquement
// au paiement, il n'y a donc PAS de clé distincte par opérateur.
// ─── Clé API YouTube Panel (insertion directe, super_admin) ──────────────────
function YoutubeKeyPanel() {
  const [state, setState] = useState(null)
  const [apiKey, setApiKey] = useState('')
  const [cacheTtl, setCacheTtl] = useState(300)
  const [maxSearchLen, setMaxSearchLen] = useState(120)
  const [enabled, setEnabled] = useState(true)
  const [downloadEnabled, setDownloadEnabled] = useState(true)
  const [adsenseClient, setAdsenseClient] = useState('')
  const [adSlot, setAdSlot] = useState('')
  const [adCountdown, setAdCountdown] = useState(5)
  const [downloadApiKey, setDownloadApiKey] = useState('')
  const [youtubeCookie, setYoutubeCookie] = useState('')
  const [downloadProxyUrl, setDownloadProxyUrl] = useState('')
  const [cobaltApiUrl, setCobaltApiUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')

  const load = () => walletAdminApi.getYoutube().then((r) => {
    setState(r)
    setCacheTtl(r.cacheTtl ?? 300)
    setMaxSearchLen(r.maxSearchLen ?? 120)
    setEnabled(r.enabled !== false)
    setDownloadEnabled(r.downloadEnabled !== false)
    setAdsenseClient(r.adsenseClient || '')
    setAdSlot(r.adSlot || '')
    setAdCountdown(r.adCountdown ?? 5)
    setCobaltApiUrl(r.cobaltApiUrl || '')
  }).catch(() => {})
  useEffect(() => { load() }, [])

  const save = async (extra = {}) => {
    setSaving(true); setMsg('')
    try {
      await walletAdminApi.updateYoutube({
        apiKey: apiKey || undefined,
        cacheTtl, maxSearchLen, enabled, downloadEnabled, adsenseClient, adSlot, adCountdown,
        downloadApiKey: downloadApiKey || undefined,
        youtubeCookie: youtubeCookie || undefined,
        downloadProxyUrl: downloadProxyUrl || undefined,
        cobaltApiUrl,
        ...extra,
      })
      setApiKey(''); setDownloadApiKey(''); setYoutubeCookie(''); setDownloadProxyUrl('')
      setMsg('Configuration YouTube enregistrée ✅'); await load()
    } catch (e) { setMsg(e.message || 'Erreur') }
    setSaving(false)
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 mt-4">
      <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5"><KeyRound size={15} /> Clé API YouTube (Vidéos)</h3>
      <p className="text-xs text-gray-500 mt-1 mb-3">
        Alimente la recherche et la lecture YouTube de l'espace utilisateur. La clé est chiffrée en base et n'est jamais exposée au navigateur.{' '}
        {state && (state.configured
          ? <>Statut : <b className="text-green-600">configurée</b> ({state.source === 'env' ? '.env' : 'base'}) — <span className="font-mono">{state.apiKeyMasked}</span></>
          : <>Statut : <b className="text-red-600">non configurée</b></>)}
      </p>
      <label className="block text-xs text-gray-500 mb-1">Clé API (collez pour définir/remplacer)</label>
      <input value={apiKey} onChange={(e) => setApiKey(e.target.value)} type="password" placeholder="AIza…" className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 mb-3" />
      <div className="grid grid-cols-2 gap-3 mb-3">
        <label className="text-xs text-gray-500">Cache (secondes)
          <input type="number" value={cacheTtl} onChange={(e) => setCacheTtl(Number(e.target.value))} className="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2 py-1.5" />
        </label>
        <label className="text-xs text-gray-500">Longueur max recherche
          <input type="number" value={maxSearchLen} onChange={(e) => setMaxSearchLen(Number(e.target.value))} className="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2 py-1.5" />
        </label>
      </div>
      <label className="flex items-center gap-2 text-xs text-gray-600 mb-4">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Fonctionnalité YouTube activée
      </label>

      {/* Téléchargement + publicité Google AdSense (monétisation) */}
      <div className="border-t border-gray-100 pt-3 mb-3">
        <h4 className="text-xs font-bold text-gray-800 mb-1">Téléchargement & publicité (Google AdSense)</h4>
        <p className="text-[11px] text-gray-500 mb-3">
          Une publicité s'affiche pendant quelques secondes avant chaque téléchargement de vidéo. Renseignez votre identifiant éditeur AdSense
          (<span className="font-mono">ca-pub-…</span>) et l'ID du bloc d'annonce. Ces valeurs ne sont pas secrètes (elles figurent dans la page).
        </p>
        <label className="flex items-center gap-2 text-xs text-gray-600 mb-3">
          <input type="checkbox" checked={downloadEnabled} onChange={(e) => setDownloadEnabled(e.target.checked)} /> Autoriser le téléchargement des vidéos
        </label>
        <div className="grid grid-cols-2 gap-3 mb-3">
          <label className="text-xs text-gray-500 col-span-2 sm:col-span-1">ID éditeur AdSense
            <input value={adsenseClient} onChange={(e) => setAdsenseClient(e.target.value)} placeholder="ca-pub-1234567890123456" className="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2 py-1.5" />
          </label>
          <label className="text-xs text-gray-500 col-span-2 sm:col-span-1">ID du bloc d'annonce (slot)
            <input value={adSlot} onChange={(e) => setAdSlot(e.target.value)} placeholder="1234567890" className="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2 py-1.5" />
          </label>
          <label className="text-xs text-gray-500">Durée de la pub (secondes)
            <input type="number" min="0" max="30" value={adCountdown} onChange={(e) => setAdCountdown(Number(e.target.value))} className="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2 py-1.5" />
          </label>
        </div>
      </div>

      {/* Moteur de téléchargement KATDTUBE — Anti-blocage VPS (HTTP 403 / LOGIN_REQUIRED) */}
      <div className="border-t border-gray-100 pt-3 mb-4 space-y-2.5">
        <h4 className="text-xs font-bold text-gray-800">Moteur de téléchargement KATDTUBE (anti-blocage VPS)</h4>
        <p className="text-[11px] text-gray-500">
          YouTube bloque fréquemment les adresses IP de serveur VPS (erreur 403 / anti-bot). Renseignez <b>au moins une</b> des options ci-dessous
          pour garantir des téléchargements 100 % fiables (toutes les valeurs sensibles sont chiffrées en base) :
        </p>

        <div>
          <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
            <span>
              1. Clé API <span className="font-mono">video-download-api.com</span> (recommandé, rapide sur VPS)
              {state?.downloadApiKeyConfigured && (
                <span className="ml-1.5 text-green-600 font-semibold">• configurée ({state.downloadApiKeyMasked})</span>
              )}
            </span>
            {state?.downloadApiKeyConfigured && (
              <button type="button" onClick={() => save({ clearDownloadApiKey: true })} className="text-[11px] text-red-600 hover:underline">Effacer</button>
            )}
          </div>
          <input
            value={downloadApiKey}
            onChange={(e) => setDownloadApiKey(e.target.value)}
            type="password"
            placeholder="Collez votre clé API video-download-api.com…"
            className="w-full text-sm border border-gray-200 rounded-lg px-3 py-1.5"
          />
        </div>

        <div>
          <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
            <span>
              2. Cookie de session YouTube (gratuit — contourne « Sign in to confirm you're not a bot »)
              {state?.youtubeCookieConfigured && <span className="ml-1.5 text-green-600 font-semibold">• configuré</span>}
            </span>
            {state?.youtubeCookieConfigured && (
              <button type="button" onClick={() => save({ clearYoutubeCookie: true })} className="text-[11px] text-red-600 hover:underline">Effacer</button>
            )}
          </div>
          <input
            value={youtubeCookie}
            onChange={(e) => setYoutubeCookie(e.target.value)}
            type="password"
            placeholder="VISITOR_INFO1_LIVE=…; SID=…; HSID=…; SSID=…; SAPISID=…"
            className="w-full text-sm border border-gray-200 rounded-lg px-3 py-1.5"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
              <span>
                3. Proxy HTTP résidentiel (optionnel)
                {state?.downloadProxyConfigured && <span className="ml-1 text-green-600 font-semibold">• actif</span>}
              </span>
              {state?.downloadProxyConfigured && (
                <button type="button" onClick={() => save({ clearDownloadProxy: true })} className="text-[11px] text-red-600 hover:underline">Effacer</button>
              )}
            </div>
            <input
              value={downloadProxyUrl}
              onChange={(e) => setDownloadProxyUrl(e.target.value)}
              type="password"
              placeholder="http://user:pass@proxy:port"
              className="w-full text-sm border border-gray-200 rounded-lg px-2 py-1.5"
            />
          </div>
          <label className="text-xs text-gray-500">4. URL Cobalt auto-hébergé (optionnel)
            <input
              value={cobaltApiUrl}
              onChange={(e) => setCobaltApiUrl(e.target.value)}
              placeholder="http://127.0.0.1:9000"
              className="mt-1 w-full text-sm border border-gray-200 rounded-lg px-2 py-1.5"
            />
          </label>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button onClick={() => save()} disabled={saving} className="bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg px-5 py-2 disabled:opacity-50">
          {saving ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        {msg && <span className="text-xs text-gray-600">{msg}</span>}
      </div>
    </div>
  )
}

function IkeepayKeysPanel() {
  const [loading, setLoading] = useState(true)
  const [state, setState] = useState({ mode: 'test', configured: false, keys: {} }) // clés masquées
  const [mode, setMode] = useState('test')
  const [code, setCode] = useState('')
  const [form, setForm] = useState({ publicKeyTest: '', publicKeyLive: '', apiKeyTest: '', webhookSecretTest: '', apiKeyLive: '', webhookSecretLive: '' })
  const [sending, setSending] = useState(false)
  const [revealing, setRevealing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showSecret, setShowSecret] = useState(false)

  const load = () => {
    setLoading(true)
    walletAdminApi.getIkeepay()
      .then((r) => { setState(r); setMode(r.mode || 'test') })
      .catch((e) => alert(e.message))
      .finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [])

  const requestCode = async () => {
    setSending(true)
    try {
      await walletAdminApi.requestIkeepayCode()
      alert('Un code de vérification a été envoyé à l\'email administrateur. Il est valable 10 minutes.')
    } catch (e) { alert(e.message) }
    setSending(false)
  }

  const reveal = async () => {
    if (!code.trim()) return alert('Saisissez d\'abord le code reçu par email.')
    setRevealing(true)
    try {
      const r = await walletAdminApi.revealIkeepay(code.trim())
      setForm({
        publicKeyTest: r.keys?.publicKeyTest || '',
        publicKeyLive: r.keys?.publicKeyLive || '',
        apiKeyTest: r.keys?.apiKeyTest || '',
        webhookSecretTest: r.keys?.webhookSecretTest || '',
        apiKeyLive: r.keys?.apiKeyLive || '',
        webhookSecretLive: r.keys?.webhookSecretLive || '',
      })
    } catch (e) { alert(e.message) }
    setRevealing(false)
  }

  const save = async () => {
    if (!code.trim()) return alert('Saisissez le code reçu par email pour confirmer la modification.')
    setSaving(true)
    try {
      const payload = { mode, code: code.trim() }
      for (const k of ['publicKeyTest', 'publicKeyLive', 'apiKeyTest', 'webhookSecretTest', 'apiKeyLive', 'webhookSecretLive']) {
        if (form[k] && form[k].trim()) payload[k] = form[k].trim()
      }
      await walletAdminApi.updateIkeepay(payload)
      alert('Clés API Ikeepay enregistrées ✅')
      setCode('')
      setForm({ publicKeyTest: '', publicKeyLive: '', apiKeyTest: '', webhookSecretTest: '', apiKeyLive: '', webhookSecretLive: '' })
      load()
    } catch (e) { alert(e.message) }
    setSaving(false)
  }

  if (loading) return <div className="flex justify-center py-10"><Loader2 size={24} className="animate-spin text-blue-600" /></div>

  const isLive = mode === 'live'
  const pubField = isLive ? 'publicKeyLive' : 'publicKeyTest'
  const pkField = isLive ? 'apiKeyLive' : 'apiKeyTest'
  const skField = isLive ? 'webhookSecretLive' : 'webhookSecretTest'
  const pubPlaceholder = (isLive ? state.keys?.publicKeyLive : state.keys?.publicKeyTest) || 'pk_live_… (clé publique)'
  const pkPlaceholder = (isLive ? state.keys?.apiKeyLive : state.keys?.apiKeyTest) || 'clé API secrète Ikeepay'
  const skPlaceholder = (isLive ? state.keys?.webhookSecretLive : state.keys?.webhookSecretTest) || 'secret webhook (optionnel)'

  return (
    <div className="space-y-5 max-w-xl">
      <div>
        <h3 className="text-sm font-bold text-gray-900 flex items-center gap-1.5"><KeyRound size={15} /> Clés API Ikeepay (Mobile Money)</h3>
        <p className="text-xs text-gray-500 mt-0.5">
          Passerelle de collecte et de payout (MTN / Orange / Wave / Moov…). Renseignez la clé publique (pk_…, pour le paiement inline) et la clé API secrète (x-api-key, pour l'API serveur), par environnement. L'opérateur est choisi automatiquement au moment du paiement. Le secret de webhook (optionnel) sécurise les notifications entrantes.
        </p>
      </div>

      {/* Statut */}
      <div className={`flex items-center gap-2 text-xs rounded-lg px-3 py-2 ${state.configured ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'}`}>
        {state.configured ? <CheckCircle size={14} /> : <Info size={14} />}
        {state.configured
          ? <span>Clés configurées — environnement actif : <b>{state.mode === 'live' ? 'Production (live)' : 'Test'}</b></span>
          : <span>Aucune clé configurée pour le moment.</span>}
      </div>

      {/* Environnement */}
      <div>
        <label className="text-xs font-medium text-gray-600 block mb-1">Environnement à configurer</label>
        <div className="flex gap-2">
          {['test', 'live'].map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${mode === m ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'}`}>
              {m === 'live' ? 'Production (live)' : 'Test'}
            </button>
          ))}
        </div>
      </div>

      {/* Étape 1 : code de sécurité */}
      <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-700"><ShieldCheck size={14} /> Vérification de sécurité</div>
        <p className="text-xs text-gray-500">Pour révéler ou modifier les clés, demandez un code à usage unique envoyé à l'email administrateur.</p>
        <div className="flex gap-2">
          <input value={code} onChange={(e) => setCode(e.target.value)} className="input text-sm flex-1" placeholder="Code reçu par email (6 chiffres)" inputMode="numeric" />
          <button type="button" onClick={requestCode} disabled={sending} className="btn-ghost text-sm flex items-center gap-1.5 whitespace-nowrap">
            {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Recevoir le code
          </button>
        </div>
        <button type="button" onClick={reveal} disabled={revealing || !code.trim()} className="btn-ghost text-sm flex items-center gap-1.5">
          {revealing ? <Loader2 size={14} className="animate-spin" /> : <Eye size={14} />} Révéler les clés existantes
        </button>
      </div>

      {/* Étape 2 : clés */}
      <div className="space-y-3">
        <div>
          <label className="text-xs font-medium text-gray-600 block mb-1">Clé publique (pk_…) — {isLive ? 'Live' : 'Test'}</label>
          <input value={form[pubField]} onChange={(e) => setForm({ ...form, [pubField]: e.target.value })}
            className="input text-sm w-full font-mono" placeholder={pubPlaceholder} />
        </div>
        <div>
          <label className="text-xs font-medium text-gray-600 block mb-1">Clé API secrète (x-api-key) — {isLive ? 'Live' : 'Test'}</label>
          <input value={form[pkField]} onChange={(e) => setForm({ ...form, [pkField]: e.target.value })}
            className="input text-sm w-full font-mono" placeholder={pkPlaceholder} />
        </div>
        <div>
          <label className="text-xs font-medium text-gray-600 block mb-1">Secret webhook — {isLive ? 'Live' : 'Test'}</label>
          <div className="relative">
            <input type={showSecret ? 'text' : 'password'} value={form[skField]} onChange={(e) => setForm({ ...form, [skField]: e.target.value })}
              className="input text-sm w-full font-mono pr-10" placeholder={skPlaceholder} />
            <button type="button" onClick={() => setShowSecret((s) => !s)} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
              {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>
        <p className="text-[11px] text-gray-400">Laissez un champ vide pour conserver la clé actuelle. Les valeurs grisées (ex. « ab••••cd ») sont les clés déjà enregistrées, masquées.</p>
      </div>

      <div className="flex justify-end">
        <button type="button" onClick={save} disabled={saving || !code.trim()} className="btn-primary text-sm flex items-center gap-1.5">
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Enregistrer les clés
        </button>
      </div>
    </div>
  )
}

export default function AdminPlatformPage() {
  const { user } = useAuth()
  const [searchParams] = useSearchParams()
  const [tab, setTab] = useState(searchParams.get('tab') || 'posts')

  const platformQ = useCachedFetch('/platform?', async () => {
    const r = await platformApi.get()
    return r.data || {}
  }, [])

  const platformData = platformQ.data
  const loading = platformQ.loading

  const refresh = () => {
    cache.invalidate('/platform')
    platformQ.refetch()
  }

  // Ouvre directement l'onglet passé en query (?tab=api) même si la page est déjà montée.
  useEffect(() => {
    const t = searchParams.get('tab')
    if (t) setTab(t)
  }, [searchParams])

  if (user?.role !== 'super_admin') {
    return (
      <div className="p-8 text-center text-red-500">
        Accès réservé à l'administrateur.
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-900">Gestion de la plateforme</h1>
        <p className="text-sm text-gray-500 mt-0.5">Publications, contenu, contacts et donations KATD-SCHÜLE</p>
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 border-b border-gray-200 overflow-x-auto scrollbar-hide">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
              tab === t.id
                ? 'border-blue-600 text-blue-700'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            <t.icon size={14} />
            {t.label}
          </button>
        ))}
      </div>

      {/* Content */}
      {loading ? (
        <div className="text-center py-10"><Loader2 size={28} className="animate-spin text-blue-600 mx-auto" /></div>
      ) : (
        <>
          {tab === 'identity' && <IdentityPanel platformData={platformData} refresh={refresh} />}
          {tab === 'privacy' && <PrivacyPolicyPanel platformData={platformData} refresh={refresh} />}
          {tab === 'cgu' && <CguPanel platformData={platformData} refresh={refresh} />}
          {tab === 'posts' && <PostsPanel />}
          {tab === 'resources' && <ResourcesPanel />}
          {tab === 'about' && <AboutPanel platformData={platformData} refresh={refresh} />}
          {tab === 'contacts' && <ContactsPanel platformData={platformData} refresh={refresh} />}
          {tab === 'support' && <DonationsPanel platformData={platformData} refresh={refresh} />}
          {tab === 'experiences' && <ExperiencesPanel />}
          {tab === 'payments' && <PaymentsPanel />}
          {tab === 'plans' && <PlansPanel />}
          {tab === 'api' && <><IkeepayKeysPanel /><YoutubeKeyPanel /></>}
          {tab === 'adsense' && <AdSensePanel platformData={platformData} refresh={refresh} />}
          {tab === 'news' && <NewsDemoPanel />}
          {tab === 'whatsapp' && <WhatsAppPanel platformData={platformData} refresh={refresh} />}
        </>
      )}
    </div>
  )
}