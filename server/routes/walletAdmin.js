// routes/walletAdmin.js — Admin: traitement des retraits + clés API Ikeepay sécurisées
const express = require('express')
const router = express.Router()
const bcrypt = require('bcryptjs')
const { protect } = require('../middleware/auth')
const User = require('../models/User')
const Wallet = require('../models/Wallet')
const WithdrawalRequest = require('../models/WithdrawalRequest')
const CollectAgent = require('../models/CollectAgent')
const PaymentIntent = require('../models/PaymentIntent')
const WalletTransaction = require('../models/WalletTransaction')
const IkeepayConfig = require('../models/IkeepayConfig')
const YoutubeConfig = require('../models/YoutubeConfig')
const wallet = require('../services/walletService')
const ikeepay = require('../services/ikeepayService')
const { encrypt, decrypt, mask } = require('../utils/crypto')
const { sendEmail } = require('../utils/emailService')

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'valdeslando15@gmail.com').toLowerCase()

// Garde : super-admin global OU email admin configuré
function isAdmin(u){ return u && (u.role === 'super_admin' || u.role === 'admin' || (u.email||'').toLowerCase() === ADMIN_EMAIL) }
function adminOnly(req, res, next){ if(!isAdmin(req.user)) return res.status(403).json({ message: 'Accès réservé à l\'administrateur' }); next() }
// Garde stricte : rôle super_admin (clés API). L'email ADMIN_EMAIL ne sert PAS à se connecter,
// il reçoit uniquement le code de déverrouillage (voir route /ikeepay/request-code).
function superAdminOnly(req, res, next){ if(req.user.role !== 'super_admin') return res.status(403).json({ message: 'Action réservée au super-administrateur' }); next() }

// Synchronise le sous-document CollectAgent.commissionWithdrawals lors d'un paiement ou d'un remboursement admin.
async function syncCollectCommissionWithdrawal(wr, action) {
  if (!wr || wr.source !== 'collect_commission') return null
  const agent = wr.collectAgent
    ? await CollectAgent.findById(wr.collectAgent)
    : await CollectAgent.findOne({ user: wr.user })
  if (!agent) return null

  let sub = null
  if (wr.commissionWithdrawalId && Array.isArray(agent.commissionWithdrawals)) {
    sub = agent.commissionWithdrawals.id(wr.commissionWithdrawalId)
  }
  if (!sub && Array.isArray(agent.commissionWithdrawals)) {
    sub = [...agent.commissionWithdrawals]
      .reverse()
      .find((w) => w.destination === 'momo' && Number(w.amount) === Number(wr.amount) && w.status !== 'rejected')
  }

  if (action === 'paid') {
    if (sub) sub.status = 'completed'
    await agent.save()
    return agent
  }

  if (action === 'refund') {
    const amt = Number(wr.amount) || 0
    agent.commissionBalance = (agent.commissionBalance || 0) + amt
    agent.commissionTotalWithdrawn = Math.max(0, (agent.commissionTotalWithdrawn || 0) - amt)
    if (sub) sub.status = 'rejected'
    // Recalcule la date du dernier retrait valide pour ne pas bloquer l'agent 30 jours suite à une annulation
    const validWithdrawals = (agent.commissionWithdrawals || [])
      .filter((w) => w.status !== 'rejected' && w.withdrawnAt)
      .sort((a, b) => new Date(b.withdrawnAt) - new Date(a.withdrawnAt))
    agent.lastCommissionWithdrawal = validWithdrawals.length ? validWithdrawals[0].withdrawnAt : null
    await agent.save()
    return agent
  }
  return agent
}

// ───────────────────── RETRAITS (file 24h & Ikeepay Payout) ─────────────────────
// GET /api/admin/withdrawals?status=pending|paid|rejected|all
router.get('/withdrawals', protect, adminOnly, async (req, res) => {
  try {
    const filter = {}
    if (req.query.status && req.query.status !== 'all') filter.status = req.query.status
    const list = await WithdrawalRequest.find(filter).sort({ createdAt: -1 }).populate('user', 'name email role').limit(200)
    res.json({ success: true, withdrawals: list })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// POST /api/admin/withdrawals/:id/payout — déclenche le virement réel via l'API Ikeepay
router.post('/withdrawals/:id/payout', protect, adminOnly, async (req, res) => {
  try {
    const wr = await WithdrawalRequest.findById(req.params.id)
    if (!wr) return res.status(404).json({ message: 'Demande introuvable' })
    if (wr.status === 'paid' && wr.providerPayoutId) {
      return res.status(400).json({ message: 'Ce retrait a déjà été envoyé via Ikeepay (ID: ' + wr.providerPayoutId + ').' })
    }
    if (wr.status === 'rejected') return res.status(400).json({ message: 'Cette demande a été rejetée.' })

    const ikeepay = require('../services/ikeepayService')
    const base = (process.env.SERVER_URL || '').replace(/\/$/, '')
    const providerRef = wr.providerRef || ('wd_' + Date.now())

    // Appelle l'API Ikeepay pour décaisser vers Orange/MTN
    const payout = await ikeepay.createPayout({
      amount: wr.netAmount,
      phone: wr.momoNumber,
      operator: wr.momoOperator,
      accountName: wr.accountName,
      country: wr.country || 'CM',
      currency: wr.currency || 'XAF',
      reference: providerRef,
      callbackUrl: base + '/api/payments/webhook',
    })

    if (payout.transaction_id || payout.id) {
      wr.providerPayoutId = payout.transaction_id || payout.id
      wr.status = 'paid'
      wr.processedBy = req.user._id
      wr.processedAt = new Date()
      wr.adminNote = 'Virement Ikeepay envoyé avec succès (ID: ' + (payout.transaction_id || payout.id) + ')'
      await wr.save()

      // Si le retrait provient des commissions collecte, on met à jour son statut chez l'agent ;
      // sinon, on débloque définitivement le montant verrouillé sur le portefeuille principal.
      if (wr.source === 'collect_commission') {
        try { await syncCollectCommissionWithdrawal(wr, 'paid') } catch (_) {}
      } else {
        try { await wallet.settleLocked(wr.user, wr.amount) } catch (_) {}
      }

      try {
        const u = await User.findById(wr.user)
        if (u?.email) {
          await sendEmail({
            to: u.email,
            subject: 'Retrait envoyé — KATD-SCHÜLE',
            html: '<p>Votre retrait de <b>' + wr.amount.toLocaleString('fr-FR') + ' FCFA</b> a été envoyé avec succès sur votre compte ' + wr.momoNumber + ' via Ikeepay.</p>',
          })
        }
      } catch (e) {}

      return res.json({
        success: true,
        message: 'Virement Ikeepay envoyé avec succès ! Transaction ID : ' + (payout.transaction_id || payout.id),
        payout,
      })
    } else {
      throw new Error('Réponse inattendue d\'Ikeepay (aucun identifiant de transaction renvoyé)')
    }
  } catch (err) {
    console.error('[Admin Payout Error]:', err.message, err.data || '')
    try {
      const wr = await WithdrawalRequest.findById(req.params.id)
      if (wr) {
        wr.adminNote = "Échec virement Ikeepay : " + err.message
        await wr.save()
      }
    } catch (_) {}
    let userMsg = "Ikeepay a retourné une erreur : " + err.message
    if (/solde insuffisant/i.test(err.message)) {
      userMsg = "Solde insuffisant dans votre portefeuille PRO Décaissement Ikeepay (" + err.message + "). Votre solde standard Ikeepay doit être transféré ou crédité vers votre portefeuille PRO H2H pour permettre les virements automatiques. Vous pouvez aussi marquer le retrait comme 'Payé manuellement' si vous transférez les fonds par vos propres moyens."
    }
    return res.status(err.status || 400).json({
      message: userMsg,
      data: err.data,
    })
  }
})

// PUT /api/admin/withdrawals/:id/pay — marquer comme payé manuellement (sans appel Ikeepay)
router.put('/withdrawals/:id/pay', protect, adminOnly, async (req, res) => {
  try {
    const wr = await WithdrawalRequest.findById(req.params.id)
    if (!wr) return res.status(404).json({ message: 'Demande introuvable' })
    if (wr.status === 'paid') return res.json({ success: true, message: 'Déjà payé' })
    if (wr.status === 'rejected') return res.status(400).json({ message: 'Demande déjà rejetée' })
    if (wr.source === 'collect_commission') {
      await syncCollectCommissionWithdrawal(wr, 'paid')
    } else {
      await wallet.settleLocked(wr.user, wr.amount)
    }
    wr.status = 'paid'; wr.processedBy = req.user._id; wr.processedAt = new Date()
    wr.adminNote = req.body.note || 'Payé manuellement par admin (sans appel Ikeepay)'
    await wr.save()
    try { const u = await User.findById(wr.user); if(u?.email) await sendEmail({ to: u.email,
      subject: 'Retrait effectué — KATD-SCHÜLE',
      html: '<p>Votre retrait de <b>' + wr.amount.toLocaleString('fr-FR') + ' FCFA</b> a été validé manuellement et envoyé sur ' + wr.momoNumber + '.</p>' }) } catch(e){}
    res.json({ success: true, message: 'Retrait marqué comme payé manuellement' })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// Handler partagé : annuler un retrait et recréditer le compte source (portefeuille principal OU commissions collecte)
async function handleRefundWithdrawal(req, res) {
  try {
    const wr = await WithdrawalRequest.findById(req.params.id)
    if (!wr) return res.status(404).json({ message: 'Demande introuvable' })
    if (wr.status === 'rejected') return res.json({ success: true, message: 'Déjà rejeté et remboursé' })

    const reason = (req.body && req.body.reason) || "Remboursement par l'administrateur"
    const isCollectComm = wr.source === 'collect_commission'

    if (isCollectComm) {
      const updatedAgent = await syncCollectCommissionWithdrawal(wr, 'refund')
      if (!updatedAgent) {
        return res.status(404).json({ message: 'Compte agent de collecte introuvable pour recréditer les commissions.' })
      }
    } else if (wr.status === 'pending') {
      await wallet.unlock(wr.user, wr.amount)
    } else {
      // Si déjà marqué payé par erreur sans virement réel, on recrédite le solde
      await wallet.credit(wr.user, {
        amount: wr.amount,
        type: 'withdrawal_refund',
        description: 'Remboursement retrait non envoyé — ' + reason,
      })
    }

    const accountLabel = isCollectComm ? 'votre compte commissions de collecte' : 'votre portefeuille'
    wr.status = 'rejected'
    wr.processedBy = req.user._id
    wr.processedAt = new Date()
    wr.rejectionReason = reason
    wr.adminNote = (isCollectComm ? 'Remboursé sur le compte commissions de collecte : ' : 'Remboursé sur le portefeuille : ') + reason
    await wr.save()

    try {
      const u = await User.findById(wr.user)
      if (u?.email) {
        await sendEmail({
          to: u.email,
          subject: 'Retrait remboursé — KATD-SCHÜLE',
          html: '<p>Votre demande de retrait de <b>' + wr.amount.toLocaleString('fr-FR') + ' FCFA</b> a été annulée et le montant recrédité sur ' + accountLabel + '.</p><p>Motif : ' + reason + '</p>',
        })
      }
    } catch (e) {}

    res.json({
      success: true,
      message: 'Demande annulée et montant de ' + wr.amount.toLocaleString('fr-FR') + ' FCFA recrédité sur ' + (isCollectComm ? 'le compte commissions de collecte.' : 'le portefeuille.'),
    })
  } catch (err) { res.status(500).json({ message: err.message }) }
}

// POST /api/admin/withdrawals/:id/refund — annuler et rembourser le compte source de l'utilisateur
router.post('/withdrawals/:id/refund', protect, adminOnly, handleRefundWithdrawal)

// PUT /api/admin/withdrawals/:id/reject — alias de rejet
router.put('/withdrawals/:id/reject', protect, adminOnly, async (req, res) => {
  req.body = { reason: (req.body && req.body.reason) || 'Rejeté par administrateur' }
  return handleRefundWithdrawal(req, res)
})

// GET /api/admin/withdrawal-config — consultation du seuil minimum de retrait
router.get('/withdrawal-config', protect, adminOnly, async (req, res) => {
  try {
    const cfg = await IkeepayConfig.findOne({ singleton: 'ikeepay' })
    const minWithdrawal = (cfg && typeof cfg.minWithdrawal === 'number' && cfg.minWithdrawal > 0) ? cfg.minWithdrawal : 100
    res.json({ success: true, minWithdrawal })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// PUT /api/admin/withdrawal-config — modification du seuil minimum de retrait
router.put('/withdrawal-config', protect, adminOnly, async (req, res) => {
  try {
    const { minWithdrawal } = req.body
    const val = Math.max(10, Number(minWithdrawal) || 100)
    let cfg = await IkeepayConfig.findOne({ singleton: 'ikeepay' })
    if (!cfg) cfg = new IkeepayConfig({ singleton: 'ikeepay' })
    cfg.minWithdrawal = val
    cfg.updatedBy = req.user._id
    await cfg.save()
    res.json({ success: true, minWithdrawal: val, message: 'Seuil minimum de retrait fixé à ' + val.toLocaleString('fr-FR') + ' F' })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// ───────────────────── PAIEMENTS IKEEPAY (collectes) ─────────────────────
// GET /api/admin/payments?purpose=subscription&status=approved — argent entrant Ikeepay
// Consultation seule : le statut est mis à jour automatiquement par le webhook Ikeepay.
router.get('/payments', protect, adminOnly, async (req, res) => {
  try {
    const filter = {}
    const { purpose, status, q } = req.query
    if (purpose && ['subscription', 'enrollment', 'deposit'].includes(purpose)) filter.purpose = purpose
    if (status && ['pending', 'approved', 'rejected', 'expired'].includes(status)) filter.status = status
    if (q && String(q).trim()) {
      const rx = new RegExp(String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      filter.$or = [{ reference: rx }, { payerName: rx }, { payerEmail: rx }, { payerPhone: rx }, { providerTransactionId: rx }, { sebpayTransactionId: rx }]
    }
    const list = await PaymentIntent.find(filter)
      .sort({ createdAt: -1 })
      .populate('school', 'name')
      .populate('initiatedBy', 'name email')
      .populate('beneficiary', 'name email')
      .limit(300)
      .lean()
    res.json({ success: true, payments: list })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// POST /api/admin/payments/:id/approve — validation manuelle d'un paiement (ex: si encaissé sur Ikeepay mais webhook en attente)
router.post('/payments/:id/approve', protect, adminOnly, async (req, res) => {
  try {
    const cleanId = String(req.params.id || '').replace(/^p_/, '')
    const intent = await PaymentIntent.findById(cleanId)
    if (!intent) return res.status(404).json({ message: 'Paiement introuvable' })
    if (intent.fulfilled) return res.status(400).json({ message: 'Ce paiement a déjà été validé et traité.' })
    const { applyOutcome } = require('./payments')
    await applyOutcome(intent, 'approved', { manual: true, approvedBy: req.user._id, at: new Date() })
    res.json({ success: true, message: 'Paiement validé avec succès. Les fonds ont été crédités.' })
  } catch (err) {
    res.status(500).json({ message: err.message })
  }
})

// GET /api/admin/payments/stats — synthèse (encaissé / en attente / rejeté) par finalité
router.get('/payments/stats', protect, adminOnly, async (req, res) => {
  try {
    const rows = await PaymentIntent.aggregate([
      { $group: {
        _id: { purpose: '$purpose', status: '$status' },
        count: { $sum: 1 },
        total: { $sum: '$amount' },
      } },
    ])
    // Agrège en { approved: {count,total}, pending:{...}, rejected:{...}, byPurpose:{...} }
    const stats = { approved: { count: 0, total: 0 }, pending: { count: 0, total: 0 }, rejected: { count: 0, total: 0 }, byPurpose: {} }
    for (const r of rows) {
      const st = r._id.status, pu = r._id.purpose || 'autre'
      if (stats[st]) { stats[st].count += r.count; stats[st].total += r.total }
      if (!stats.byPurpose[pu]) stats.byPurpose[pu] = { count: 0, total: 0, approvedTotal: 0 }
      stats.byPurpose[pu].count += r.count
      stats.byPurpose[pu].total += r.total
      if (st === 'approved') stats.byPurpose[pu].approvedTotal += r.total
    }
    res.json({ success: true, stats })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// ───────────────────── TRANSACTIONS (grand livre unifié) ─────────────────────
// Groupes de rôles : personnel de la plateforme vs utilisateurs/parents/élèves
const STAFF_ROLES = ['super_admin', 'admin', 'directeur', 'enseignant']
const USER_ROLES = ['utilisateur', 'parent', 'eleve']
function roleGroup(role) { return USER_ROLES.includes(role) ? 'users' : 'staff' }

// Libellés lisibles des natures d'opération (WalletTransaction.type + PaymentIntent.purpose)
const CATEGORY_LABELS = {
  subscription: 'Souscription', enrollment: 'Inscription élève', deposit: 'Dépôt portefeuille',
  salary_transfer: 'Transfert salaire', salary_received: 'Salaire reçu',
  withdrawal: 'Retrait', withdrawal_refund: 'Remboursement retrait', adjustment: 'Ajustement',
  transfer_sent: 'Transfert envoyé', transfer_received: 'Transfert reçu',
  transfer_fee: 'Frais de transfert', fee_collected: 'Frais encaissés',
  pension_payment: 'Paiement pension', pension_received: 'Pension reçue',
  merchant_signup: 'Activation marchand', merchant_funding: 'Approvisionnement marchand',
  merchant_commission: 'Commission marchand', referral_bonus: 'Bonus parrainage',
  interest: 'Intérêt', maintenance_fee: 'Frais de maintenance',
  merchant: 'Activation marchand', shareholder: 'Souscription actionnaire',
  shareholder_subscription: 'Souscription actionnaire',
  shareholder_gain: 'Gain actionnaire',
}

// Construit un filtre de dates { createdAt: { $gte, $lte } } à partir de from/to (YYYY-MM-DD)
function buildDateFilter(from, to) {
  const f = {}
  if (from) { const d = new Date(from); if (!isNaN(d)) f.$gte = d }
  if (to) { const d = new Date(to); if (!isNaN(d)) { d.setHours(23, 59, 59, 999); f.$lte = d } }
  return Object.keys(f).length ? { createdAt: f } : {}
}

function normalizeWalletTx(tx) {
  const o = tx.owner || {}
  const cp = tx.counterparty || null
  // Retrait : statut réel de la demande (pending → en attente de confirmation admin) + détails MoMo
  const wr = tx.withdrawal && typeof tx.withdrawal === 'object' ? tx.withdrawal : null
  const WR_STATUS = { pending: 'pending', processing: 'pending', paid: 'completed', rejected: 'rejected' }
  const status = tx.type === 'withdrawal' && wr ? (WR_STATUS[wr.status] || 'pending') : 'completed'
  const withdrawal = tx.type === 'withdrawal' ? {
    id: wr ? String(wr._id) : null,
    status: wr ? wr.status : null,
    momoNumber: (wr && wr.momoNumber) || (tx.meta && tx.meta.momoNumber) || '',
    momoOperator: (wr && wr.momoOperator) || (tx.meta && tx.meta.momoOperator) || '',
    accountName: (wr && wr.accountName) || (tx.meta && tx.meta.accountName) || '',
    fee: (wr && wr.fee) ?? (tx.meta && tx.meta.fee) ?? 0,
    netAmount: (wr && wr.netAmount) ?? (tx.meta && tx.meta.netAmount) ?? 0,
  } : null
  return {
    _id: 'w_' + tx._id, source: 'wallet', date: tx.createdAt,
    category: tx.type, categoryLabel: CATEGORY_LABELS[tx.type] || tx.type,
    direction: tx.direction, amount: tx.amount, currency: tx.currency || 'XOF',
    status,
    withdrawal,
    actor: {
      id: o._id, name: o.name || '—', role: o.role || '', email: o.email || '',
      phone: o.phone || '', matricule: o.matricule || '', accountNo: o.walletAccountNo || '',
      group: roleGroup(o.role),
    },
    counterparty: cp ? { name: cp.name, role: cp.role } : null,
    description: tx.description || '',
  }
}

function normalizeIntent(pi) {
  const by = pi.initiatedBy || {}
  const role = by.role || 'directeur'
  return {
    _id: 'p_' + pi._id, rawId: String(pi._id), source: 'ikeepay', date: pi.createdAt,
    category: pi.purpose, categoryLabel: CATEGORY_LABELS[pi.purpose] || pi.purpose,
    direction: 'credit', amount: pi.amount, currency: pi.currency || 'XOF',
    status: pi.status,
    canApprove: pi.status === 'pending',
    reference: pi.reference || '',
    actor: {
      id: by._id, name: pi.payerName || by.name || (pi.meta && pi.meta.directorName) || '—',
      role, email: pi.payerEmail || by.email || '',
      phone: pi.payerPhone || '', matricule: by.matricule || '', accountNo: by.walletAccountNo || '',
      group: roleGroup(role),
    },
    counterparty: pi.school ? { name: pi.school.name, role: 'school' } : null,
    description: (pi.meta && (pi.meta.planName || pi.meta.schoolName)) || pi.reference || '',
  }
}

// GET /api/admin/transactions — toutes les souscriptions + paiements (personnel & utilisateurs)
// Union : grand livre portefeuille (WalletTransaction) + collectes Ikeepay non converties en écriture
// (souscriptions + tentatives non abouties). Filtres : type, statut, groupe (staff/users/rôle), dates, q.
// Renvoie la liste paginée ET les statistiques sur l'ensemble filtré.
router.get('/transactions', protect, adminOnly, async (req, res) => {
  try {
    const { category, status, group, from, to, q } = req.query
    const page = Math.max(1, parseInt(req.query.page) || 1)
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50))
    const dateFilter = buildDateFilter(from, to)

    // Grand livre : tous les mouvements de portefeuille
    const walletDocs = await WalletTransaction.find(dateFilter)
      .sort({ createdAt: -1 })
      .populate('owner', 'name role email phone matricule walletAccountNo')
      .populate('counterparty', 'name role')
      .populate('withdrawal', 'status momoNumber momoOperator accountName fee netAmount')
      .limit(8000).lean()

    // Collectes Ikeepay : souscriptions (jamais écrites au grand livre) + tentatives non abouties
    // (les dépôts/inscriptions approuvés sont déjà représentés par leur écriture de portefeuille).
    const intentDocs = await PaymentIntent.find({
      ...dateFilter,
      $or: [{ purpose: 'subscription' }, { status: { $ne: 'approved' } }],
    }).sort({ createdAt: -1 })
      .populate('initiatedBy', 'name role email matricule walletAccountNo')
      .populate('school', 'name')
      .limit(3000).lean()

    // Retraits de commissions de collecte Mobile Money (source 'collect_commission', hors WalletTransaction)
    const commWrDocs = await WithdrawalRequest.find({
      ...dateFilter,
      source: 'collect_commission',
    }).sort({ createdAt: -1 })
      .populate('user', 'name role email phone matricule walletAccountNo')
      .limit(1000).lean()

    const WR_STATUS_MAP = { pending: 'pending', processing: 'pending', paid: 'completed', rejected: 'rejected' }
    const commWrItems = commWrDocs.map((wr) => {
      const u = wr.user || {}
      return {
        _id: 'wr_' + wr._id,
        source: 'collect_commission',
        date: wr.createdAt,
        category: 'withdrawal',
        categoryLabel: 'Retrait commissions collecte',
        direction: 'debit',
        amount: wr.amount,
        currency: wr.currency || 'XAF',
        status: WR_STATUS_MAP[wr.status] || 'pending',
        withdrawal: {
          id: String(wr._id),
          status: wr.status,
          source: 'collect_commission',
          momoNumber: wr.momoNumber || '',
          momoOperator: wr.momoOperator || '',
          accountName: wr.accountName || '',
          fee: wr.fee || 0,
          netAmount: wr.netAmount || wr.amount,
        },
        actor: {
          id: u._id, name: u.name || wr.accountName || '—', role: u.role || wr.role || '',
          email: u.email || '', phone: u.phone || wr.momoNumber || '',
          matricule: u.matricule || '', accountNo: u.walletAccountNo || '',
          group: roleGroup(u.role || wr.role),
        },
        counterparty: null,
        description: (wr.reason || 'Retrait commissions de collecte (70%)') + ' vers ' + (wr.momoOperator || 'MoMo').toUpperCase() + ' ' + wr.momoNumber,
      }
    })

    let items = [...walletDocs.map(normalizeWalletTx), ...intentDocs.map(normalizeIntent), ...commWrItems]

    // Filtres en mémoire (sur l'union normalisée)
    if (category) items = items.filter((i) => i.category === category)
    if (status) items = items.filter((i) => i.status === status)
    if (group) {
      if (group === 'staff' || group === 'users') items = items.filter((i) => i.actor.group === group)
      else items = items.filter((i) => i.actor.role === group) // rôle précis
    }
    if (q && String(q).trim()) {
      const rx = new RegExp(String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      items = items.filter((i) => rx.test(i.actor.name) || rx.test(i.actor.phone) ||
        rx.test(i.actor.matricule) || rx.test(i.actor.accountNo) || rx.test(i.actor.email) || rx.test(i.description))
    }

    items.sort((a, b) => new Date(b.date) - new Date(a.date))

    // Statistiques sur l'ensemble filtré (avant pagination)
    const stats = {
      totalCount: items.length, totalIn: 0, totalOut: 0,
      byCategory: {}, byStatus: {}, byGroup: { staff: { count: 0, total: 0 }, users: { count: 0, total: 0 } },
    }
    for (const i of items) {
      if (i.direction === 'debit') stats.totalOut += i.amount
      else stats.totalIn += i.amount
      const c = (stats.byCategory[i.category] ||= { label: i.categoryLabel, count: 0, total: 0 })
      c.count++; c.total += i.amount
      const s = (stats.byStatus[i.status] ||= { count: 0, total: 0 })
      s.count++; s.total += i.amount
      const g = stats.byGroup[i.actor.group]; if (g) { g.count++; g.total += i.amount }
    }
    stats.net = stats.totalIn - stats.totalOut

    const total = items.length
    const pages = Math.max(1, Math.ceil(total / limit))
    const paged = items.slice((page - 1) * limit, (page - 1) * limit + limit)

    res.json({ success: true, transactions: paged, total, page, pages, stats })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// ───────────────────── FRAIS DE TRANSACTION (versés à l'admin) ─────────────────────
// GET /api/admin/transaction-fees — frais encaissés par l'administrateur (type 'fee_collected').
// Détaille le payeur (identifiants, nom, téléphone, date), le type et le montant du frais.
// Filtres : dates, groupe (staff/users), q. Stats : total, moyenne, par groupe, par période (jour/mois).
router.get('/transaction-fees', protect, adminOnly, async (req, res) => {
  try {
    const { group, from, to, q, feeType } = req.query
    const period = req.query.period === 'day' ? 'day' : 'month'
    const page = Math.max(1, parseInt(req.query.page) || 1)
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit) || 50))
    const dateFilter = buildDateFilter(from, to)

    const docs = await WalletTransaction.find({ type: 'fee_collected', ...dateFilter })
      .sort({ createdAt: -1 })
      .populate('counterparty', 'name role email phone matricule walletAccountNo')
      .limit(10000).lean()

    const FEE_LABELS = {
      transfer: 'Frais de transfert (0,25%)',
      withdrawal: 'Frais de retrait (1%)',
      maintenance: 'Frais de maintenance',
      collect: 'Frais de collecte journalière (1 100 FCFA / client)',
      deposit: 'Frais de dépôt Mobile Money (1%)',
    }
    let fees = docs.map((tx) => {
      const p = tx.counterparty || {}
      // Distingue frais de transfert (0,25%), retrait (1%), maintenance, collecte et dépôt (1%) via meta.feeType.
      const ft = tx.meta && tx.meta.feeType
      const kind = ft === 'withdrawal' ? 'withdrawal' : ft === 'maintenance' ? 'maintenance' : ft === 'collect' ? 'collect' : ft === 'deposit' ? 'deposit' : 'transfer'
      const isCollect = kind === 'collect'
      const agencyName = tx.meta?.agencyName || tx.meta?.agentName || ''
      const agentDisplayName = isCollect && agencyName
        ? `Agence ${agencyName}${tx.meta?.agentName ? ` (${tx.meta.agentName})` : ''}`
        : (p.name || '—')

      return {
        _id: String(tx._id), date: tx.createdAt,
        feeType: kind,
        feeLabel: FEE_LABELS[kind] || FEE_LABELS.transfer,
        amount: tx.amount, currency: tx.currency || 'XOF',
        baseAmount: (tx.meta && tx.meta.baseAmount) || null,
        rate: (tx.meta && tx.meta.rate) || (kind === 'withdrawal' || kind === 'deposit' ? 0.01 : kind === 'maintenance' ? null : kind === 'collect' ? null : 0.0025),
        isCollect,
        clientCount: tx.meta?.clientCount || (isCollect ? Math.round(tx.amount / 1100) : null),
        agencyName: tx.meta?.agencyName || null,
        agentName: tx.meta?.agentName || null,
        payer: {
          id: p._id, name: agentDisplayName, role: isCollect ? 'agent_collecte' : (p.role || ''), email: p.email || '',
          phone: p.phone || '', matricule: p.matricule || '', accountNo: p.walletAccountNo || '',
          group: isCollect ? 'collect' : roleGroup(p.role),
        },
      }
    })

    if (['transfer', 'withdrawal', 'maintenance', 'collect', 'deposit'].includes(feeType)) fees = fees.filter((f) => f.feeType === feeType)
    if (group) {
      if (group === 'staff' || group === 'users' || group === 'collect') fees = fees.filter((f) => f.payer.group === group)
      else fees = fees.filter((f) => f.payer.role === group)
    }
    if (q && String(q).trim()) {
      const rx = new RegExp(String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      fees = fees.filter((f) => rx.test(f.payer.name) || rx.test(f.payer.phone) ||
        rx.test(f.payer.matricule) || rx.test(f.payer.accountNo) || rx.test(f.payer.email) ||
        rx.test(f.agencyName || '') || rx.test(f.agentName || ''))
    }

    // Statistiques
    const stats = {
      totalCount: fees.length, totalAmount: 0, avg: 0,
      byGroup: { staff: { count: 0, total: 0 }, users: { count: 0, total: 0 }, collect: { count: 0, total: 0 } },
      byType: { transfer: { count: 0, total: 0 }, withdrawal: { count: 0, total: 0 }, maintenance: { count: 0, total: 0 }, collect: { count: 0, total: 0 }, deposit: { count: 0, total: 0 } },
      collectAgenciesSummary: {},
      byPeriod: [], period,
    }
    const periodMap = {}
    for (const f of fees) {
      stats.totalAmount += f.amount
      const g = stats.byGroup[f.payer.group]; if (g) { g.count++; g.total += f.amount }
      const ty = stats.byType[f.feeType]; if (ty) { ty.count++; ty.total += f.amount }
      if (f.isCollect && (f.agencyName || f.agentName)) {
        const agKey = f.agencyName || f.agentName
        const item = (stats.collectAgenciesSummary[agKey] ||= { agencyName: agKey, agentName: f.agentName || agKey, totalClients: 0, totalAmount: 0, opsCount: 0 })
        item.totalClients += (f.clientCount || 0)
        item.totalAmount += f.amount
        item.opsCount++
      }
      const d = new Date(f.date)
      const key = period === 'day'
        ? d.toISOString().slice(0, 10)
        : d.toISOString().slice(0, 7)
      const pm = (periodMap[key] ||= { period: key, count: 0, total: 0 })
      pm.count++; pm.total += f.amount
    }
    stats.avg = fees.length ? Math.round(stats.totalAmount / fees.length) : 0
    stats.byPeriod = Object.values(periodMap).sort((a, b) => (a.period < b.period ? 1 : -1))

    const total = fees.length
    const pages = Math.max(1, Math.ceil(total / limit))
    const paged = fees.slice((page - 1) * limit, (page - 1) * limit + limit)

    let adminWallet = await Wallet.findOne({ owner: req.user._id })
    if (!adminWallet) {
      const superAdmin = await wallet.getPlatformAdmin()
      if (superAdmin) adminWallet = await Wallet.findOne({ owner: superAdmin._id })
    }
    const availableBalance = adminWallet ? adminWallet.balance : 0

    res.json({ success: true, fees: paged, total, page, pages, stats, availableBalance })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// POST /api/admin/transaction-fees/withdraw — Retrait des frais de transaction vers Mobile Money
router.post('/transaction-fees/withdraw', protect, adminOnly, async (req, res) => {
  try {
    const { amount, momoNumber, momoOperator, accountName, country = 'CM', pin, password } = req.body
    const amt = Number(amount)
    if (!amt || amt < 100) {
      return res.status(400).json({ message: 'Le montant minimum de retrait est de 100 FCFA' })
    }
    if (!momoNumber || !String(momoNumber).trim()) {
      return res.status(400).json({ message: 'Numéro Mobile Money requis' })
    }
    if (!accountName || !String(accountName).trim()) {
      return res.status(400).json({ message: 'Le nom du titulaire Mobile Money est obligatoire' })
    }
    if (!momoOperator) {
      return res.status(400).json({ message: "L'opérateur Mobile Money est requis" })
    }

    // Authentification de sécurité : vérification du PIN ou du mot de passe
    const u = await User.findById(req.user._id).select('+walletPin +password')
    let authValid = false
    if (pin && u.walletPin) {
      authValid = await bcrypt.compare(String(pin), u.walletPin)
    }
    if (!authValid && password && u.password) {
      authValid = await bcrypt.compare(String(password), u.password)
    }
    if (!authValid) {
      return res.status(401).json({ message: 'Code PIN ou mot de passe incorrect' })
    }

    // Portefeuille admin
    let w = await Wallet.findOne({ owner: req.user._id })
    if (!w) {
      const superAdmin = await wallet.getPlatformAdmin()
      if (superAdmin && String(superAdmin._id) !== String(req.user._id)) {
        w = await Wallet.findOne({ owner: superAdmin._id })
      }
    }
    if (!w) {
      w = await wallet.getOrCreateWallet(req.user._id, { role: 'admin' })
    }

    if (w.balance < amt) {
      return res.status(400).json({
        message: `Solde insuffisant pour ce retrait. Solde disponible : ${w.balance.toLocaleString('fr-FR')} FCFA`,
      })
    }

    const normCountry = String(country || 'CM').trim().toUpperCase()
    const targetCurrency = ikeepay.getCountryCurrency ? ikeepay.getCountryCurrency(normCountry) : (normCountry === 'CM' ? 'XAF' : 'XOF')
    const providerRef = 'wd_admin_' + Date.now()
    const base = (process.env.SERVER_URL || '').replace(/\/$/, '')
    const holderName = String(accountName).trim()

    // 1. Déclenche le payout direct via Ikeepay vers le Mobile Money de l'administrateur
    let payout
    try {
      payout = await ikeepay.createPayout({
        amount: amt,
        phone: String(momoNumber).trim(),
        operator: momoOperator,
        accountName: holderName,
        country: normCountry,
        currency: targetCurrency,
        reference: providerRef,
        callbackUrl: base + '/api/payments/webhook',
      })
    } catch (ikeepayErr) {
      console.error('[Admin Fees Payout Error]:', ikeepayErr.message, ikeepayErr.data || '')
      return res.status(400).json({
        message: `Ikeepay a retourné une erreur : ${ikeepayErr.message}`,
      })
    }

    const payoutId = payout?.transaction_id || payout?.id || providerRef

    // 2. Débit atomique du portefeuille admin
    const debitRes = await wallet.debit(w.owner, {
      amount: amt,
      type: 'withdrawal',
      description: `Retrait des frais de transaction vers ${momoOperator.toUpperCase()} ${momoNumber} (${holderName})`,
      meta: {
        momoNumber,
        momoOperator,
        accountName: holderName,
        country: normCountry,
        currency: targetCurrency,
        payoutId,
        providerRef,
        feeWithdrawal: true,
      },
    })

    // 3. Enregistrement dans WithdrawalRequest pour la traçabilité
    const wr = await WithdrawalRequest.create({
      user: req.user._id,
      wallet: w._id,
      role: 'admin',
      amount: amt,
      fee: 0,
      netAmount: amt,
      currency: targetCurrency,
      country: normCountry,
      momoNumber: String(momoNumber).trim(),
      momoOperator,
      accountName: holderName,
      status: 'paid',
      providerRef,
      providerPayoutId: payoutId,
      processedBy: req.user._id,
      processedAt: new Date(),
      adminNote: `Retrait de frais transféré avec succès vers Mobile Money (${payoutId})`,
    })

    // Mémorise le dernier compte de retrait
    try {
      await User.updateOne(
        { _id: req.user._id },
        {
          $set: {
            externalAccount: {
              operator: momoOperator || '',
              number: String(momoNumber).trim(),
              name: holderName,
              country: normCountry,
            },
          },
        }
      )
    } catch (_) {}

    res.json({
      success: true,
      message: `Retrait de ${amt.toLocaleString('fr-FR')} FCFA envoyé avec succès sur votre compte Mobile Money ${momoNumber} !`,
      transactionId: payoutId,
      availableBalance: debitRes?.wallet?.balance ?? w.balance - amt,
      withdrawal: wr,
    })
  } catch (err) {
    console.error('[Admin Fees Withdraw Error]:', err)
    res.status(500).json({ message: err.message || 'Erreur lors du traitement du retrait' })
  }
})

// ───────────────────── CLÉS API IKEEPAY (sécurisées) ─────────────────────
// GET /api/admin/ikeepay — état (clés masquées, jamais en clair)
router.get('/ikeepay', protect, superAdminOnly, async (req, res) => {
  try {
    const cfg = await IkeepayConfig.findOne({ singleton: 'ikeepay' })
    if (!cfg) return res.json({ success: true, mode: process.env.IKEEPAY_MODE || 'test', configured: false,
      keys: { publicKeyTest: '', publicKeyLive: '', apiKeyTest: '', webhookSecretTest: '', apiKeyLive: '', webhookSecretLive: '' } })
    res.json({ success: true, mode: cfg.mode, configured: true, keys: {
      publicKeyTest: cfg.publicKeyTest || '', publicKeyLive: cfg.publicKeyLive || '',
      apiKeyTest: mask(decrypt(cfg.apiKeyTest)), webhookSecretTest: mask(decrypt(cfg.webhookSecretTest)),
      apiKeyLive: mask(decrypt(cfg.apiKeyLive)), webhookSecretLive: mask(decrypt(cfg.webhookSecretLive)) } })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// POST /api/admin/ikeepay/request-code — envoie un PIN à l'email admin pour déverrouiller
router.post('/ikeepay/request-code', protect, superAdminOnly, async (req, res) => {
  try {
    const u = await User.findById(req.user._id).select('+pinResetCode +pinResetExpires')
    const code = ('' + Math.floor(100000 + Math.random() * 900000))
    u.pinResetCode = await bcrypt.hash('ikeepay:' + code, 10)
    u.pinResetExpires = new Date(Date.now() + 10 * 60 * 1000)
    await u.save()
    await sendEmail({ to: ADMIN_EMAIL, subject: 'Code de déverrouillage des clés API — KATD-SCHÜLE',
      html: '<div style="font-family:Arial;max-width:520px;margin:auto"><h2>Déverrouillage des clés API Ikeepay</h2>' +
        '<p>Code valable 10 minutes :</p><div style="font-size:28px;font-weight:bold;letter-spacing:6px;background:#f3f4f6;padding:16px;text-align:center;border-radius:8px">' + code + '</div></div>' })
    res.json({ success: true, message: 'Code envoyé à l\'email administrateur' })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// Vérifie le code de déverrouillage (sans le consommer si reveal)
async function verifyUnlock(userId, code){
  const u = await User.findById(userId).select('+pinResetCode +pinResetExpires')
  if (!u.pinResetCode || !u.pinResetExpires || u.pinResetExpires < new Date()) return false
  return await bcrypt.compare('ikeepay:' + String(code||''), u.pinResetCode)
}

// POST /api/admin/ikeepay/reveal — révèle les clés en clair (exige le code email)
router.post('/ikeepay/reveal', protect, superAdminOnly, async (req, res) => {
  try {
    if (!(await verifyUnlock(req.user._id, req.body.code))) return res.status(401).json({ message: 'Code invalide ou expiré' })
    const cfg = await IkeepayConfig.findOne({ singleton: 'ikeepay' })
    if (!cfg) return res.json({ success: true, keys: {} })
    res.json({ success: true, keys: {
      publicKeyTest: cfg.publicKeyTest || '', publicKeyLive: cfg.publicKeyLive || '',
      apiKeyTest: decrypt(cfg.apiKeyTest), webhookSecretTest: decrypt(cfg.webhookSecretTest),
      apiKeyLive: decrypt(cfg.apiKeyLive), webhookSecretLive: decrypt(cfg.webhookSecretLive) } })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// PUT /api/admin/ikeepay — modifie les clés (exige le code email)
router.put('/ikeepay', protect, superAdminOnly, async (req, res) => {
  try {
    if (!(await verifyUnlock(req.user._id, req.body.code))) return res.status(401).json({ message: 'Code invalide ou expiré' })
    const { mode, publicKeyTest, publicKeyLive, apiKeyTest, webhookSecretTest, apiKeyLive, webhookSecretLive } = req.body
    let cfg = await IkeepayConfig.findOne({ singleton: 'ikeepay' })
    if (!cfg) cfg = new IkeepayConfig({ singleton: 'ikeepay' })
    if (mode) cfg.mode = mode
    // Clés publiques (pk_…) : non secrètes, stockées en clair.
    if (publicKeyTest !== undefined && publicKeyTest !== '') cfg.publicKeyTest = publicKeyTest
    if (publicKeyLive !== undefined && publicKeyLive !== '') cfg.publicKeyLive = publicKeyLive
    if (apiKeyTest !== undefined && apiKeyTest !== '') cfg.apiKeyTest = encrypt(apiKeyTest)
    if (webhookSecretTest !== undefined && webhookSecretTest !== '') cfg.webhookSecretTest = encrypt(webhookSecretTest)
    if (apiKeyLive !== undefined && apiKeyLive !== '') cfg.apiKeyLive = encrypt(apiKeyLive)
    if (webhookSecretLive !== undefined && webhookSecretLive !== '') cfg.webhookSecretLive = encrypt(webhookSecretLive)
    cfg.updatedBy = req.user._id
    await cfg.save()
    // consomme le code après modification
    const u = await User.findById(req.user._id).select('+pinResetCode +pinResetExpires')
    u.pinResetCode = null; u.pinResetExpires = null; await u.save()
    res.json({ success: true, message: 'Clés API mises à jour' })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// ───────────────── Clé API YouTube (insertion directe, super_admin) ─────────────────
// GET /api/admin/youtube — état : clé MASQUÉE (jamais en clair) + source + réglages.
router.get('/youtube', protect, superAdminOnly, async (req, res) => {
  try {
    const cfg = await YoutubeConfig.findOne({ singleton: 'youtube' })
    const envKey = process.env.YOUTUBE_API_KEY || ''
    const dbKey = cfg ? (decrypt(cfg.apiKey) || '') : ''
    const effective = dbKey || envKey

    const dlApiKey = (cfg ? decrypt(cfg.downloadApiKey) : '') || process.env.YOUTUBE_DOWNLOAD_API_KEY || process.env.LOADER_API_KEY || ''
    const ytCookie = (cfg ? decrypt(cfg.youtubeCookie) : '') || process.env.YOUTUBE_COOKIE || ''
    const dlProxy = (cfg ? decrypt(cfg.downloadProxyUrl) : '') || process.env.YOUTUBE_PROXY_URL || ''
    const cobaltUrl = (cfg && cfg.cobaltApiUrl) || process.env.COBALT_API_URL || ''

    res.json({
      success: true,
      configured: !!effective,
      source: dbKey ? 'db' : (envKey ? 'env' : 'none'),
      apiKeyMasked: mask(effective),
      cacheTtl: cfg ? cfg.cacheTtl : 300,
      maxSearchLen: cfg ? cfg.maxSearchLen : 120,
      enabled: cfg ? cfg.enabled !== false : true,
      // Téléchargement + publicité AdSense (non secrets)
      downloadEnabled: cfg ? cfg.downloadEnabled !== false : true,
      adsenseClient: cfg ? (cfg.adsenseClient || '') : '',
      adSlot: cfg ? (cfg.adSlot || '') : '',
      adCountdown: cfg && cfg.adCountdown != null ? cfg.adCountdown : 5,
      // Moteur de téléchargement anti-blocage VPS (secrets toujours masqués)
      downloadApiKeyConfigured: !!dlApiKey,
      downloadApiKeyMasked: mask(dlApiKey),
      youtubeCookieConfigured: !!ytCookie,
      downloadProxyConfigured: !!dlProxy,
      cobaltApiUrl: cobaltUrl,
    })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

// PUT /api/admin/youtube — colle/met à jour la clé (CHIFFRÉE) + réglages. Insertion directe.
router.put('/youtube', protect, superAdminOnly, async (req, res) => {
  try {
    const {
      apiKey, cacheTtl, maxSearchLen, enabled, downloadEnabled, adsenseClient, adSlot, adCountdown,
      downloadApiKey, clearDownloadApiKey, youtubeCookie, clearYoutubeCookie, downloadProxyUrl, clearDownloadProxy, cobaltApiUrl,
    } = req.body
    let cfg = await YoutubeConfig.findOne({ singleton: 'youtube' })
    if (!cfg) cfg = new YoutubeConfig({ singleton: 'youtube' })
    if (apiKey !== undefined && String(apiKey).trim() !== '') cfg.apiKey = encrypt(String(apiKey).trim())
    if (cacheTtl !== undefined) cfg.cacheTtl = Math.max(0, Number(cacheTtl) || 0)
    if (maxSearchLen !== undefined) cfg.maxSearchLen = Math.max(10, Number(maxSearchLen) || 120)
    if (enabled !== undefined) cfg.enabled = !!enabled
    // Téléchargement + publicité AdSense (valeurs non secrètes)
    if (downloadEnabled !== undefined) cfg.downloadEnabled = !!downloadEnabled
    if (adsenseClient !== undefined) cfg.adsenseClient = String(adsenseClient).trim()
    if (adSlot !== undefined) cfg.adSlot = String(adSlot).trim()
    if (adCountdown !== undefined) cfg.adCountdown = Math.min(30, Math.max(0, Number(adCountdown) || 0))
    // Paramètres moteur téléchargement anti-blocage VPS (chiffrés)
    if (clearDownloadApiKey) cfg.downloadApiKey = ''
    else if (downloadApiKey !== undefined && String(downloadApiKey).trim() !== '') cfg.downloadApiKey = encrypt(String(downloadApiKey).trim())
    if (clearYoutubeCookie) cfg.youtubeCookie = ''
    else if (youtubeCookie !== undefined && String(youtubeCookie).trim() !== '') {
      const { extractCookieFromInput } = require('../services/youtubeDownloadService')
      const cleanedCookie = extractCookieFromInput(String(youtubeCookie).trim())
      if (!cleanedCookie) return res.status(400).json({ message: 'Aucun cookie valide détecté dans le texte collé (vérifiez que la commande cURL contient bien -b ou Cookie).' })
      cfg.youtubeCookie = encrypt(cleanedCookie)
    }
    if (clearDownloadProxy) cfg.downloadProxyUrl = ''
    else if (downloadProxyUrl !== undefined && String(downloadProxyUrl).trim() !== '') cfg.downloadProxyUrl = encrypt(String(downloadProxyUrl).trim())
    if (cobaltApiUrl !== undefined) cfg.cobaltApiUrl = String(cobaltApiUrl).trim().replace(/\/+$/, '')

    cfg.updatedBy = req.user._id
    await cfg.save()
    try { require('../services/youtubeDownloadService').invalidateConfigCache() } catch (_) {}
    res.json({ success: true, message: 'Configuration YouTube enregistrée' })
  } catch (err) { res.status(500).json({ message: err.message }) }
})

module.exports = router
