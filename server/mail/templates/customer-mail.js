// Müşterilere genel e-posta — şablonlar ve görünüm (4.10.0, karar 348).
// Yönetici yalnızca DÜZ METİN yazar (konu, başlık, metin, isteğe bağlı düğme); HTML yazamaz. Metin burada kaçışlanır,
// boş satır = yeni paragraf, tek satır sonu = <br>. Şablon yalnızca renk / süs / hazır metni belirler; e-posta ortak GKH
// düzeniyle (brandedHtml: logo) gider. Görsel varsa e-postaya GÖMÜLÜR (Content-ID) — dış adresten yüklenmez.
// E-posta programlarıyla uyum: tablo düzeni, satır içi stiller, düz renk zeminler (arka plan resmi yok), emoji süsleri.
import { brandedHtml } from '../layout.js';

/** Görselin e-posta içindeki kimliği (Content-ID) */
export const CUSTOMER_MAIL_IMAGE_CID = 'gorsel@takip';

export const CUSTOMER_MAIL_TEMPLATES = /** @type {const} */ (['GENERAL', 'NEW_YEAR', 'CHRISTMAS', 'IMPORTANT', 'IMAGE_ONLY']);
export const CUSTOMER_MAIL_LANGS = /** @type {const} */ (['ro', 'tr']);

/** "Sadece resim" şablonu (4.10.0): bant ve başlık yok, metin isteğe bağlı, görsel ZORUNLU (deneme / kuyruk / işçi denetler) */
export const IMAGE_ONLY = 'IMAGE_ONLY';
/** Bu şablonda metin boş olabilir mi */
export const bodyOptional = (template) => template === IMAGE_ONLY;
/** Bu şablon görselsiz gönderilemez */
export const imageRequired = (template) => template === IMAGE_ONLY;

/** Alan sınırları (karakter) */
export const CUSTOMER_MAIL_LIMITS = Object.freeze({ subject: 150, heading: 120, body: 5000, ctaLabel: 40, ctaUrl: 500 });

/**
 * Şablonların görünümü: üst bant rengi, süs (emoji), başlık rengi. Düz renkler — her posta programında aynı görünür.
 * @type {Record<string, { band: string, bandText: string, accent: string, ornament: string, footer: string }>}
 */
const LOOK = {
  GENERAL: { band: '#1e3a8a', bandText: '#ffffff', accent: '#1e3a8a', ornament: '✉️', footer: '#eff6ff' },
  NEW_YEAR: { band: '#0f172a', bandText: '#fcd34d', accent: '#b45309', ornament: '✨ 🎆 🥂 🎆 ✨', footer: '#fffbeb' },
  CHRISTMAS: { band: '#14532d', bandText: '#ffffff', accent: '#b91c1c', ornament: '🎄 ❄️ 🎁 ❄️ 🎄', footer: '#f0fdf4' },
  IMPORTANT: { band: '#c2410c', bandText: '#ffffff', accent: '#c2410c', ornament: '⚠️', footer: '#fff7ed' },
  IMAGE_ONLY: { band: '', bandText: '', accent: '#1e3a8a', ornament: '', footer: '' },
};

/**
 * Şablonun hazır metni (yeni e-posta bu metinle açılır; Yönetici değiştirebilir). Bant yazısı sabittir.
 * @type {Record<string, Record<'ro' | 'tr', { band: string, subject: string, heading: string, body: string }>>}
 */
export const TEMPLATE_TEXT = {
  GENERAL: {
    ro: {
      band: 'Informare',
      subject: 'Informare de la GKH Trading Invest',
      heading: 'Stimați clienți,',
      body: 'Vă scriem pentru a vă informa despre ...\n\nPentru orice întrebare, vă stăm la dispoziție.\n\nCu stimă,\nEchipa GKH Trading Invest',
    },
    tr: {
      band: 'Bilgilendirme',
      subject: 'GKH Trading Invest bilgilendirme',
      heading: 'Değerli müşterimiz,',
      body: 'Sizi ... hakkında bilgilendirmek isteriz.\n\nHer türlü sorunuz için bize ulaşabilirsiniz.\n\nSaygılarımızla,\nGKH Trading Invest ekibi',
    },
  },
  NEW_YEAR: {
    ro: {
      band: 'La mulți ani!',
      subject: 'La mulți ani 2027! — GKH Trading Invest',
      heading: 'Un An Nou fericit!',
      body: 'Vă mulțumim pentru încrederea și colaborarea din acest an.\n\nVă dorim un An Nou plin de sănătate, bucurii și succes, iar noi vom fi alături de dumneavoastră și în 2027.\n\nLa mulți ani!\nEchipa GKH Trading Invest',
    },
    tr: {
      band: 'Mutlu yıllar!',
      subject: 'Mutlu yıllar 2027! — GKH Trading Invest',
      heading: 'Yeni yılınız kutlu olsun!',
      body: 'Bu yıl boyunca gösterdiğiniz güven ve iş birliği için teşekkür ederiz.\n\nYeni yılın size sağlık, mutluluk ve başarı getirmesini diler, 2027\'de de yanınızda olmaktan mutluluk duyarız.\n\nMutlu yıllar!\nGKH Trading Invest ekibi',
    },
  },
  CHRISTMAS: {
    ro: {
      band: 'Crăciun fericit!',
      subject: 'Crăciun fericit! — GKH Trading Invest',
      heading: 'Sărbători fericite!',
      body: 'În această perioadă specială vă mulțumim pentru colaborare.\n\nVă dorim un Crăciun liniștit, alături de cei dragi, și sărbători pline de bucurie.\n\nCrăciun fericit!\nEchipa GKH Trading Invest',
    },
    tr: {
      band: 'Mutlu Noeller!',
      subject: 'Mutlu Noeller! — GKH Trading Invest',
      heading: 'İyi bayramlar!',
      body: 'Bu özel günlerde iş birliğiniz için teşekkür ederiz.\n\nSevdiklerinizle huzurlu ve mutlu bir Noel geçirmenizi dileriz.\n\nMutlu Noeller!\nGKH Trading Invest ekibi',
    },
  },
  IMPORTANT: {
    ro: {
      band: 'Anunț important',
      subject: 'Anunț important — GKH Trading Invest',
      heading: 'Stimați clienți,',
      body: 'Vă informăm că ...\n\nVă mulțumim pentru înțelegere.\n\nCu stimă,\nEchipa GKH Trading Invest',
    },
    tr: {
      band: 'Önemli duyuru',
      subject: 'Önemli duyuru — GKH Trading Invest',
      heading: 'Değerli müşterimiz,',
      body: '... konusunda sizi bilgilendirmek isteriz.\n\nAnlayışınız için teşekkür ederiz.\n\nSaygılarımızla,\nGKH Trading Invest ekibi',
    },
  },
  // Bant yazısı yok; tek satırlık isteğe bağlı metin (yalnızca resimden oluşan e-postayı bazı servisler spam sayabilir)
  IMAGE_ONLY: {
    ro: { band: '', subject: 'La mulți ani! — GKH Trading Invest', heading: '', body: 'La mulți ani! Echipa GKH Trading Invest' },
    tr: { band: '', subject: 'Mutlu yıllar! — GKH Trading Invest', heading: '', body: 'Mutlu yıllar! GKH Trading Invest ekibi' },
  },
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const pickTemplate = (t) => (CUSTOMER_MAIL_TEMPLATES.includes(/** @type {any} */ (t)) ? /** @type {typeof CUSTOMER_MAIL_TEMPLATES[number]} */ (t) : 'GENERAL');
export const pickLang = (l) => (l === 'tr' ? 'tr' : 'ro');

/** Düğme adresi: yalnızca https, kullanıcı adı / şifre yok, boşluk / denetim karakteri yok. Geçersizse null. */
export function ctaHref(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > CUSTOMER_MAIL_LIMITS.ctaUrl || /[\s\u0000-\u001f\u007f<>"'\\]/.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** Satır sonlarını tek biçime getirir, sondaki boşlukları atar */
const norm = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();

/** Düz metin → paragraflar (boş satır ayırır); her paragrafın satırları <br> ile */
function paragraphs(body, color, align = 'left') {
  return norm(body).split(/\n{2,}/).filter(Boolean)
    .map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:${color};text-align:${align};">${p.split('\n').map(esc).join('<br>')}</p>`)
    .join('\n');
}

/**
 * E-postanın konusu, HTML'i ve düz metni.
 * @param {{ template?: string, lang?: string, subject: string, heading?: string, body: string, ctaLabel?: string | null,
 *   ctaUrl?: string | null, image?: boolean | string | null }} m
 *   image: true → gömülü görsel (cid), metin → önizleme için görsel adresi (yalnızca sayfada), boş → görsel yok
 * @returns {{ subject: string, html: string, text: string }}
 */
export function renderCustomerMail(m) {
  const template = pickTemplate(m.template);
  const lang = pickLang(m.lang);
  const look = LOOK[template];
  const band = TEMPLATE_TEXT[template][lang].band;
  const subject = norm(m.subject).replace(/\n+/g, ' ');
  const heading = norm(m.heading).replace(/\n+/g, ' ');
  const href = ctaHref(m.ctaUrl);
  const label = norm(m.ctaLabel).replace(/\n+/g, ' ');
  const imgSrc = m.image === true ? `cid:${CUSTOMER_MAIL_IMAGE_CID}` : typeof m.image === 'string' && m.image ? m.image : null;

  const imgTag = imgSrc
    ? `<img src="${esc(imgSrc)}" width="552" alt="${esc(subject)}" style="display:block;border:0;outline:none;width:100%;max-width:552px;height:auto;border-radius:8px;margin:0 auto;">`
    : '';
  const button = href && label
    ? `<div style="margin:18px 0 6px;text-align:center;"><a href="${esc(href)}" style="display:inline-block;background:${look.accent};color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;border-radius:8px;padding:11px 22px;font-family:Arial,Helvetica,sans-serif;">${esc(label)}</a></div>`
    : '';

  const html = template === IMAGE_ONLY
    // Sadece resim: logonun altında yalnızca görsel; varsa kısa metin ortada, varsa düğme
    ? [
      `<div data-template="${template}" style="text-align:center;">`,
      imgTag ? `<div style="margin:4px 0 0;">${imgTag}</div>` : '',
      norm(m.body) ? `<div style="margin:16px 0 0;">${paragraphs(m.body, '#111827', 'center')}</div>` : '',
      button,
      '</div>',
    ].filter(Boolean).join('\n')
    : [
      // Üst bant: şablon rengi + süs + sabit bant yazısı
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-radius:10px;" data-template="${template}">`,
      `<tr><td bgcolor="${look.band}" align="center" style="background:${look.band};border-radius:10px;padding:22px 16px;font-family:Arial,Helvetica,sans-serif;">`,
      `<div style="font-size:22px;line-height:1.4;">${esc(look.ornament)}</div>`,
      `<div style="font-size:26px;line-height:1.3;font-weight:bold;color:${look.bandText};margin-top:6px;">${esc(band)}</div>`,
      '</td></tr></table>',
      imgTag ? `<div style="margin:16px 0 0;text-align:center;">${imgTag}</div>` : '',
      heading ? `<h1 style="margin:20px 0 12px;font-size:20px;line-height:1.35;color:${look.accent};font-family:Arial,Helvetica,sans-serif;">${esc(heading)}</h1>` : '<div style="height:18px;"></div>',
      paragraphs(m.body, '#111827'),
      button,
      `<div style="margin:22px 0 0;height:6px;background:${look.footer};border-radius:3px;"></div>`,
    ].filter(Boolean).join('\n');

  // Düz metin bölümü boş kalmasın (sadece resim + metinsiz → konu)
  const text = ([band, '', heading, '', norm(m.body), ...(href && label ? ['', `${label}: ${href}`] : [])]
    .join('\n').replace(/\n{3,}/g, '\n\n').trim()) || subject;
  return { subject, html: brandedHtml({ lang, title: subject, body: html }), text };
}
