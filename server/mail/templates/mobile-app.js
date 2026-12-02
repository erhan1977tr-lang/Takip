// Mobil uygulama ortak bloğu + müşteri duyurusu (4.5.9 — ÖNİZLEME).
// Aynı blok iki yerde kullanılır: müşterilere tek seferlik uygulama duyurusu ve yeni müşterinin davet (şifre belirleme) e-postası.
// En önemli nokta (Erhan): uygulamayı indirdikten sonra bildirimleri AÇMAK. Mağaza bağlantıları sabittir, kişiye özel değer taşımaz.
import { brandedHtml } from '../layout.js';
import { PLAY_STORE_URL } from '../../android/store.js';
import { APP_STORE_URL } from '../../ios/store.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const APP_BLOCK = {
  tr: {
    title: 'GKH TAKİP uygulaması',
    lead: 'Ücretsiz uygulamayı telefonunuza indirin, aynı e-posta adresiniz ve şifrenizle giriş yapın.',
    play: 'Google Play\'den indir',
    playSub: 'Android',
    ios: 'App Store\'dan indir',
    iosSub: 'iPhone',
    warnTitle: 'ÖNEMLİ: İndirdikten sonra bildirimleri açın',
    warnWhy: 'Bildirimler kendiliğinden açılmaz. Açmazsanız teklif, çizim onayı ve yükleme tarihi haberleri telefonunuza gelmez.',
    steps: [
      'Uygulamayı açın ve giriş yapın.',
      'Sol üstteki ☰ menüye dokunun ve "Ayarlar"ı açın.',
      '"Telefon bildirimleri" kutusunda mavi "Bu cihazda bildirimleri aç" düğmesine dokunun.',
      'Telefon izin sorarsa "İzin ver"i seçin.',
      'Yeşil "Bu cihazda açık" yazısını görünce tamamdır. İsterseniz "Deneme bildirimi gönder" ile deneyin.',
    ],
    note: 'Her telefonda bir kez yapılır. Bildirimlerde tutar ve fiyat yazmaz; bildirime dokununca ilgili sipariş açılır.',
  },
  ro: {
    title: 'Aplicația GKH TAKİP',
    lead: 'Descărcați aplicația gratuită pe telefon și autentificați-vă cu aceeași adresă de e-mail și aceeași parolă.',
    play: 'Descărcați din Google Play',
    playSub: 'Android',
    ios: 'Descărcați din App Store',
    iosSub: 'iPhone',
    warnTitle: 'IMPORTANT: după descărcare activați notificările',
    warnWhy: 'Notificările nu se activează singure. Dacă nu le activați, nu veți primi pe telefon vești despre oferte, aprobarea desenelor și data încărcării.',
    steps: [
      'Deschideți aplicația și autentificați-vă.',
      'Atingeți meniul ☰ din stânga sus și deschideți „Setări”.',
      'În caseta „Notificări pe telefon” atingeți butonul albastru „Activează notificările pe acest dispozitiv”.',
      'Dacă telefonul cere permisiunea, alegeți „Permiteți”.',
      'Când apare textul verde „Activate pe acest dispozitiv”, totul este gata. Puteți verifica cu „Trimite o notificare de test”.',
    ],
    note: 'Se face o singură dată pe fiecare telefon. Notificările nu conțin sume sau prețuri; atingând notificarea se deschide comanda respectivă.',
  },
};

const pick = (lang) => (lang === 'tr' ? 'tr' : 'ro');

const storeButton = (url, label, sub) => `<a href="${esc(url)}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;border-radius:8px;padding:9px 16px;margin:4px 4px;min-width:170px;text-align:center;font-family:Arial,Helvetica,sans-serif;">
<span style="display:block;font-size:11px;color:#cbd5e1;line-height:1.3;">${esc(sub)}</span><span style="display:block;font-size:15px;font-weight:bold;line-height:1.3;">${esc(label)}</span></a>`;

/** Ortak blok: mağaza düğmeleri + bildirim uyarısı. @returns {{ html: string, text: string[] }} */
export function appBlock(lang) {
  const x = APP_BLOCK[pick(lang)];
  const html = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 0;border:1px solid #e2e8f0;border-radius:10px;">
<tr><td style="padding:16px 16px 6px;text-align:center;font-family:Arial,Helvetica,sans-serif;">
<div style="font-size:17px;font-weight:bold;color:#111827;">📱 ${esc(x.title)}</div>
<div style="font-size:14px;color:#475569;margin:6px 0 10px;line-height:1.5;">${esc(x.lead)}</div>
${storeButton(PLAY_STORE_URL, x.play, x.playSub)}${storeButton(APP_STORE_URL, x.ios, x.iosSub)}
</td></tr>
<tr><td style="padding:12px 16px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#fff7ed;border:2px solid #f97316;border-radius:8px;">
<tr><td style="padding:14px 16px;font-family:Arial,Helvetica,sans-serif;color:#111827;">
<div style="font-size:16px;font-weight:bold;color:#c2410c;margin:0 0 6px;">🔔 ${esc(x.warnTitle)}</div>
<div style="font-size:14px;line-height:1.5;margin:0 0 8px;">${esc(x.warnWhy)}</div>
<ol style="margin:0 0 8px;padding-left:22px;font-size:14px;line-height:1.5;">${x.steps.map((s) => `<li style="margin:0 0 5px;">${esc(s)}</li>`).join('')}</ol>
<div style="font-size:12px;line-height:1.5;color:#64748b;">${esc(x.note)}</div>
</td></tr></table>
</td></tr></table>`;
  const text = [
    x.title.toUpperCase(),
    x.lead,
    `${x.play} (${x.playSub}): ${PLAY_STORE_URL}`,
    `${x.ios} (${x.iosSub}): ${APP_STORE_URL}`,
    '',
    `*** ${x.warnTitle} ***`,
    x.warnWhy,
    ...x.steps.map((s, i) => `${i + 1}. ${s}`),
    x.note,
  ];
  return { html, text };
}

const ANN = {
  tr: {
    subject: 'GKH TAKİP uygulaması Google Play ve App Store\'da — indirdikten sonra bildirimleri açın',
    hello: 'Merhaba,',
    intro: 'GKH TAKİP artık Android ve iPhone için uygulama olarak mağazalarda. Siparişlerinizi, tekliflerinizi, çizim onaylarınızı ve yükleme tarihlerinizi telefonunuzdan takip edebilirsiniz.',
    old: 'Daha önce TAKİP\'i ana ekrana kısayol olarak eklediyseniz, uygulamayı indirip onu kullanmanızı öneririz. Bildirimleri uygulamada bir kez daha açmanız gerekir.',
    web: 'Bilgisayardan takip.gkh.ro adresini her zamanki gibi kullanmaya devam edebilirsiniz.',
    questions: 'Sorularınız için bize her zamanki iletişim kanallarımızdan yazabilirsiniz.',
    sign: 'Saygılarımızla,\nGKH Trading Invest SRL',
  },
  ro: {
    subject: 'Aplicația GKH TAKİP este în Google Play și App Store — după descărcare activați notificările',
    hello: 'Bună ziua,',
    intro: 'GKH TAKİP este acum disponibil ca aplicație pentru Android și iPhone. Puteți urmări de pe telefon comenzile, ofertele, aprobarea desenelor și datele de încărcare.',
    old: 'Dacă ați adăugat anterior TAKİP pe ecranul principal ca scurtătură, vă recomandăm să descărcați aplicația și să o folosiți pe aceasta. Notificările trebuie activate încă o dată în aplicație.',
    web: 'De pe calculator puteți folosi în continuare adresa takip.gkh.ro, ca de obicei.',
    questions: 'Pentru întrebări, vă rugăm să ne scrieți pe canalele de comunicare obișnuite.',
    sign: 'Cu stimă,\nGKH Trading Invest SRL',
  },
};

/** Müşteri duyurusu: mobil uygulamalar + bildirimleri açma. @returns {{ subject: string, text: string, html: string }} */
export function renderAnnouncementApp({ lang }) {
  const l = pick(lang);
  const x = ANN[l];
  const b = appBlock(l);
  const text = [x.hello, '', x.intro, '', ...b.text, '', x.old, x.web, '', x.questions, '', x.sign].join('\n');
  const body = `<p style="margin:0 0 12px;font-size:15px;">${esc(x.hello)}</p>
<p style="margin:0 0 4px;font-size:15px;line-height:1.55;">${esc(x.intro)}</p>
${b.html}
<p style="margin:18px 0 8px;line-height:1.55;">${esc(x.old)}</p>
<p style="margin:0 0 12px;line-height:1.55;">${esc(x.web)}</p>
<p style="color:#6b7280;margin:0 0 12px;">${esc(x.questions)}</p>
<p style="margin:0;">${esc(x.sign).replace('\n', '<br>')}</p>`;
  return { subject: x.subject, text, html: brandedHtml({ lang: l, title: x.subject, body }) };
}
