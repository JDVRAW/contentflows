const fs = require('fs');
const path = require('path');
const { PLANS } = require('./plans');
const retention = require('./retention');
const { thumbRatio } = require('./media');
// Inline brand logo so the wordmark and three squares follow the header colour; the red square and dot stay brand red.
const LOGO = fs.readFileSync(path.join(__dirname, '..', 'public', 'brand', 'contentflows-logo-color.svg'), 'utf8')
  .replace(/<title>.*?<\/title>/, '')
  .replace(/ width="[^"]*" height="[^"]*"/, '')
  .replace('role="img" aria-label="ContentFlows"', 'class="logo-svg" aria-hidden="true" focusable="false"')
  .replace(/fill="#111113"/g, 'fill="currentColor"')
  .trim();

// The Vault's mark in ContentFlows' language: three stacked layers (the Vault keeps everything), the top
// one in ContentFlows red. Paired with a "vault contentflows." wordmark set in Geist, like the domain.
// Official Vault Me mark (jdvraw/storage-platform src/components/Logo.tsx): four squircle "vault doors",
// three in the text colour at falling opacity and the fourth ContentFlows red with a keyhole.
const VAULT_MARK = `<svg class="vault-mark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
  <rect x="1.5" y="1.5" width="9.5" height="9.5" rx="2.6" fill="currentColor"/>
  <rect x="13" y="1.5" width="9.5" height="9.5" rx="2.6" fill="currentColor" opacity=".55"/>
  <rect x="1.5" y="13" width="9.5" height="9.5" rx="2.6" fill="currentColor" opacity=".3"/>
  <rect x="13" y="13" width="9.5" height="9.5" rx="2.6" fill="#E5402A"/>
  <circle cx="17.75" cy="16.9" r="1.35" fill="#111113"/><path d="M17.1 17.6h1.3l.35 2.2h-2z" fill="#111113"/></svg>`;
const VAULT_LOGO = `<span class="vault-logo">${VAULT_MARK}<span class="vault-word">Vault Me</span></span>`;

// The four-square symbol as separate shapes so each one can be animated.
const SYMBOL = (cls = '') => `<svg class="cf-symbol ${cls}" viewBox="5 5 54 54" aria-hidden="true" focusable="false">
  <rect class="sq sq1" x="5" y="5" width="22" height="22" rx="6"/><rect class="sq sq2" x="31" y="5" width="22" height="22" rx="6"/>
  <rect class="sq sq3" x="5" y="31" width="22" height="22" rx="6"/><rect class="sq sq4" x="37" y="37" width="22" height="22" rx="6"/></svg>`;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtSize = (n) => {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB']; let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
};
// Plan sizes are round numbers: "1 TB", not "1.0 TB".
const planSize = (n) => fmtSize(n).replace(/\.0 /, ' ');
const fmtDate = (d) => d ? new Date(d.replace(' ', 'T') + (d.length <= 10 ? '' : 'Z'))
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';

const TYPES = { photoshoot: 'Photoshoot', personal_branding: 'Personal Branding Shoot', music_video: 'Music video', commercial: 'Commercial',
  commercial_ad: 'Commercial AD', campaign: 'Campaign', brand_kit: 'Brand Kit', film: 'Film', podcast: 'Podcast', project: 'Final project' };

// Marketing header adapted from Antimetal (via Details): logo left, centred links with a
// sliding dot under the hovered link, a two-column mega-menu on "Product", Log in + CTA right.
const BURGER = '<svg class="am-i-open" width="16" height="12" viewBox="0 0 16 12" aria-hidden="true"><path d="M0 1h16M0 6h16M0 11h16" stroke="currentColor" stroke-width="1.4"/></svg><svg class="am-i-close" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M1 1l12 12M13 1L1 13" stroke="currentColor" stroke-width="1.4"/></svg>';
const ARROW = '<svg class="am-arrow" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M6 9.997h8m0 0-2.778-2.667M14 9.997l-2.778 2.667" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const AM_ICONS = {
  quality: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4.5" stroke="currentColor" stroke-width="1.4"/><rect class="ic-acc" x="12.5" y="12.5" width="5" height="5" rx="1.5" fill="#E5402A"/></svg>',
  speed: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 19.5h14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><g class="ic-acc"><path d="M12 15.5V5.5m0 0-4 4m4-4 4 4" stroke="#E5402A" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></g></svg>',
  easy: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M10.5 13.5a3.5 3.5 0 0 0 5 0l3-3a3.54 3.54 0 0 0-5-5l-.75.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path class="ic-acc" d="M13.5 10.5a3.5 3.5 0 0 0-5 0l-3 3a3.54 3.54 0 0 0 5 5l.75-.75" stroke="#E5402A" stroke-width="1.6" stroke-linecap="round"/></svg>',
};
// base: '/' when the header is shown on a page other than the home page, so section links go back home.
// theme: the header's starting text colour ('dark' text for the light home hero, 'light' on dark pages).
function amNav({ base = '', theme = 'dark' } = {}) {
  const rows = [
    { href: `${base}#quality`, icon: 'quality', label: 'Full quality', desc: 'Original files, never compressed' },
    { href: `${base}#speed`, icon: 'speed', label: 'Fast uploads', desc: 'Send a whole shoot in minutes' },
    { href: `${base}#easy`, icon: 'easy', label: 'Easy for clients', desc: 'One link, nothing to install' },
  ];
  const row = (r) => `<a class="am-row" href="${r.href}"><span class="am-ic">${AM_ICONS[r.icon]}</span><span class="am-txt"><b>${r.label}${ARROW}</b><small>${r.desc}</small></span></a>`;
  return `
<header class="am" id="am-header" data-theme="${theme}">
  <div class="am-bar">
    <a class="am-logo header-logo is-brand" href="/" aria-label="ContentFlows home">${LOGO}</a>
    <nav class="am-links" id="am-links" aria-label="Main">
      <button class="am-link" id="am-product" type="button" aria-expanded="false" aria-controls="am-drop">Product</button>
      <a class="am-link" href="${base}#how">How it works</a>
      <a class="am-link" href="${base}#try">Try it</a>
      <a class="am-link" href="${base ? '/pricing' : '#pricing'}">Pricing</a>
      <span class="am-dot" id="am-dot" aria-hidden="true"></span>
      <div class="am-drop" id="am-drop">
        <div class="am-card">
          <div class="am-col"><p class="am-head">Deliver</p>${rows.map(row).join('')}</div>
          <div class="am-col am-col-right"><p class="am-head">Try it</p>
            <a class="am-try" href="${base}#try" tabindex="-1" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><span class="am-try-core">${SYMBOL('')}<em>Drop your files</em></span></a>
            <a class="am-row" href="${base}#try"><span class="am-ic"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.4"/><rect x="13.5" y="3.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.4"/><rect x="3.5" y="13.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.4"/><rect class="ic-acc" x="14" y="14" width="6.5" height="6.5" rx="2" fill="#E5402A"/></svg></span><span class="am-txt"><b>Drop zone${ARROW}</b><small>Drag a shoot onto the page</small></span></a>
          </div>
        </div>
      </div>
    </nav>
    <div class="am-right">
      <a class="am-login" href="/login">Log in</a>
      <a class="am-cta" href="/signup">Start delivering</a>
      <button class="am-burger" id="am-burger" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="am-mobile">${BURGER}</button>
    </div>
  </div>
  <div class="am-mobile" id="am-mobile" aria-hidden="true">
    <nav class="am-m-links">${rows.map((r) => `<a href="${r.href}">${r.label}</a>`).join('')}<a href="${base}#how">How it works</a><a href="${base}#try">Try it</a><a href="${base ? '/pricing' : '#pricing'}">Pricing</a></nav>
    <div class="am-m-foot"><a class="am-m-login" href="/login">Log in</a><a class="fs-cta" href="/signup">Start delivering</a></div>
  </div>
</header>`;
}

// Icons for the signed-in menu, drawn like the home page ones: line art with one brand-red accent.
const APP_ICONS = {
  deliveries: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.4"/><rect x="13.5" y="3.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.4"/><rect x="3.5" y="13.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.4"/><rect class="ic-acc" x="14" y="14" width="6.5" height="6.5" rx="2" fill="#E5402A"/></svg>',
  new: AM_ICONS.speed,
  storage: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="3.5" stroke="currentColor" stroke-width="1.4"/><rect class="ic-acc" x="7" y="10.5" width="6" height="3" rx="1.5" fill="#E5402A"/></svg>',
  profile: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="8.5" r="3.75" stroke="currentColor" stroke-width="1.4"/><path d="M4.75 19.5c1.2-3.2 4-4.75 7.25-4.75s6.05 1.55 7.25 4.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M13.5 4.5h-6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path class="ic-acc" d="M11 12h8.5m0 0-3-3m3 3-3 3" stroke="#E5402A" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  portfolio: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="2.5" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 15.5l4.5-4 4 3.5 3-2.5 5 4" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle class="ic-acc" cx="16" cy="9.5" r="1.6" fill="#E5402A"/></svg>',
  ai: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5.5 12a6.5 6.5 0 1 1 13 0 6.5 6.5 0 0 1-13 0Z" stroke="currentColor" stroke-width="1.4"/><path class="ic-acc" d="M12 8.5l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1 1-2.5Z" fill="#E5402A"/></svg>',
};

// The home page header for signed-in creators: same bar, sliding dot, two-column menu and mobile
// drawer, with the app's own links. Hovering "Deliveries" opens the menu like "Product" on the home page; clicking it opens the list.
// The studio name opens a small account dropdown with Profile, Connect AI, Plans and Log out.
function appNav(user, current = '') {
  const acct = [{ href: '/profile', icon: 'profile', label: 'Profile' }, { href: '/portfolio', icon: 'portfolio', label: 'Portfolio' }, { href: '/connect', icon: 'ai', label: 'Connect AI' }, { href: '/pricing', icon: 'storage', label: 'Plans and storage' }];
  const cur = (href) => (href === current ? ' aria-current="page"' : '');
  const rows = [
    { href: '/dashboard', icon: 'deliveries', label: 'All deliveries', desc: 'Your projects, links and downloads' },
    { href: '/dashboard#new', icon: 'new', label: 'New delivery', desc: 'Send a whole shoot in minutes' },
    { href: '/portfolio', icon: 'portfolio', label: 'Portfolio', desc: 'Your best work, one link for new clients' },
    { href: '/pricing', icon: 'storage', label: 'Plans and storage', desc: 'See your space, get more' },
  ];
  const row = (r) => `<a class="am-row" href="${r.href}"><span class="am-ic">${APP_ICONS[r.icon]}</span><span class="am-txt"><b>${r.label}${ARROW}</b><small>${r.desc}</small></span></a>`;
  const studio = esc(user.studio || user.name);
  return `
<header class="am am-app" id="am-header" data-theme="light">
  <div class="am-bar">
    <a class="am-logo header-logo is-brand" href="/dashboard" aria-label="ContentFlows deliveries">${LOGO}</a>
    <nav class="am-links" id="am-links" aria-label="Main">
      <a class="am-link" id="am-product" href="/dashboard" aria-expanded="false" aria-controls="am-drop"${cur('/dashboard')}>Deliveries</a>
      <span class="am-dot" id="am-dot" aria-hidden="true"></span>
      <div class="am-drop" id="am-drop">
        <div class="am-card">
          <div class="am-col"><p class="am-head">Deliver</p>${rows.map(row).join('')}</div>
          <div class="am-col am-col-right"><p class="am-head">New delivery</p>
            <a class="am-try" href="/dashboard#new" tabindex="-1" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><span class="am-try-core">${SYMBOL('')}<em>Drop your files</em></span></a>
            <a class="am-row" href="/connect"><span class="am-ic">${APP_ICONS.ai}</span><span class="am-txt"><b>Connect AI${ARROW}</b><small>Your AI assistant and your Vault</small></span></a>
          </div>
        </div>
      </div>
    </nav>
    <div class="am-right">
      <div class="am-acct" id="am-acct">
        <button class="am-acct-btn" id="am-acct-btn" type="button" aria-expanded="false" aria-controls="am-acct-drop"><span>${studio}</span><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.75 5 6.75l3-3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <div class="am-acct-drop" id="am-acct-drop">
          <div class="am-acct-card">
            <a class="am-acct-who" href="/profile"><b>${studio}</b><small>${esc(user.email)}</small></a>
            ${acct.map((a) => `<a class="am-acct-item" href="${a.href}"${cur(a.href)}>${APP_ICONS[a.icon]}<span>${a.label}</span></a>`).join('')}
            <span class="am-acct-sep" aria-hidden="true"></span>
            <button class="am-acct-item" type="submit" form="logout-form">${APP_ICONS.logout}<span>Log out</span></button>
          </div>
        </div>
      </div>
      <a class="am-cta" href="/dashboard#new">New delivery</a>
      <button class="am-burger" id="am-burger" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="am-mobile">${BURGER}</button>
    </div>
  </div>
  <div class="am-mobile" id="am-mobile" aria-hidden="true">
    <nav class="am-m-links">${rows.map((r) => `<a href="${r.href}">${r.label}</a>`).join('')}<a href="/profile">Profile</a><a href="/connect">Connect AI</a></nav>
    <div class="am-m-foot"><span class="am-m-who"><a class="am-m-login" href="/profile">${studio}</a><button class="am-m-login" type="submit" form="logout-form">Log out</button></span><a class="fs-cta" href="/dashboard#new">New delivery</a></div>
  </div>
</header>
<form id="logout-form" method="post" action="/logout" hidden></form>`;
}

// Version tag on CSS/JS links so browsers fetch fresh files after every deploy instead of a cached copy.
const ASSET_V = (process.env.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 8) || Date.now().toString(36);
const asset = (u) => `${u}?v=${ASSET_V}`;

function layout({ title, body, user, header, current, bodyClass = '', scripts = [] }) {
  if (!header && user) header = appNav(user, current);
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ContentFlows</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500&family=Geist+Mono:wght@400;500&family=Inter:wght@400;500;600&family=Fraunces:opsz,wght@9..144,500;9..144,600&display=swap" rel="stylesheet">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/static/icons/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#111113">
<link rel="stylesheet" href="${asset('/static/styles.css')}">
</head><body class="${bodyClass}${header ? ' has-nav' : ''}">
${header || ''}
${body}
${header ? `<script src="${asset('/static/am-nav.js')}"></script>` : ''}
${scripts.map((s) => `<script src="${asset(s)}"></script>`).join('')}
</body></html>`;
}

// Home page pricing: the case for Pro and Studio, with Free as the way in. Each square in a
// card's picture is 10 GB, the whole Free plan, so the two plans read as 25 and 100 of them.
function homePricing() {
  const { free } = PLANS;
  // Sizes as people read them on the page: 1 TB is 1,000 GB, so Studio is 100 squares, not 102.
  const decimalGB = (b) => (b % 1024 ** 4 === 0 ? (b / 1024 ** 4) * 1000 : b / 1024 ** 3);
  const card = (p, cta) => {
    const n = Math.round(decimalGB(p.limit) / decimalGB(free.limit));
    const squares = Array.from({ length: n }, (_, i) => `<i style="--i:${i}"></i>`).join('');
    return `
      <article class="pcard reveal${p.id === 'pro' ? ' featured' : ''}">
        <div class="pc-vis" aria-hidden="true">
          <div class="pc-cap"><span>${n}× Free</span><span class="pc-key"><i></i>10 GB</span></div>
          <div class="pc-grid">${squares}</div>
        </div>
        <div class="pc-body">
          <h3>${p.name}</h3>
          <p class="pc-line">${esc(p.line)}</p>
          <p class="pc-space"><b>${planSize(p.limit)}</b><span>of storage · your logo on deliveries</span></p>
          <p class="pc-price"><span><b>${dollars(p.month)}</b> / month</span><small>or ${dollars(p.year)} a year, 2 months free</small></p>
          <a class="fs-cta pc-cta${cta}" href="/signup?plan=${p.id}">Start with ${p.name}</a>
        </div>
      </article>`;
  };
  return `<section class="lp lp-dark" data-header-theme="light" id="pricing">
  <div class="lp-inner price-split">
    <div class="price-copy reveal">
      <p class="lp-label">(05) Pricing</p>
      <h2 class="lp-heading">Start free. Upgrade when your work outgrows it.</h2>
      <p class="lp-body">Every studio starts with ${planSize(free.limit)} free. Pro and Studio give you room to keep every shoot and every cut online for your clients. Pro and Studio also put your own logo on every delivery.</p>
      <ul class="check-list">
        <li>Unlimited deliveries</li>
        <li>Original quality, never compressed</li>
        <li>Passwords, expiry dates and download stats</li>
        <li>Change or cancel anytime</li>
      </ul>
      <p class="price-more">Just starting? <a href="/signup">Start free with ${planSize(free.limit)}</a>, no card needed.<br><a href="/pricing">Compare every plan</a></p>
    </div>
    <div class="price-cards">${card(PLANS.pro, '')}${card(PLANS.studio, ' light')}</div>
  </div>
</section>`;
}


// Ridge lines for the home page's dusk scene (drawn for ContentFlows, not traced from anywhere).
const RIDGES = {"far": "M0,500 L0,220.4 Q0.0,220.4 10.0,225.2 Q20.0,230.1 30.0,233.4 Q40.0,236.8 50.0,238.3 Q60.0,239.8 70.0,239.4 Q80.0,239.0 90.0,236.9 Q100.0,234.9 110.0,231.7 Q120.0,228.5 130.0,224.9 Q140.0,221.2 150.0,217.8 Q160.0,214.3 170.0,211.6 Q180.0,208.9 190.0,207.3 Q200.0,205.7 210.0,205.1 Q220.0,204.5 230.0,204.7 Q240.0,205.0 250.0,205.6 Q260.0,206.2 270.0,206.7 Q280.0,207.1 290.0,207.1 Q300.0,207.0 310.0,206.2 Q320.0,205.4 330.0,203.9 Q340.0,202.4 350.0,200.4 Q360.0,198.4 370.0,196.4 Q380.0,194.4 390.0,193.0 Q400.0,191.5 410.0,191.1 Q420.0,190.7 430.0,191.5 Q440.0,192.3 450.0,194.3 Q460.0,196.4 470.0,199.4 Q480.0,202.3 490.0,205.7 Q500.0,209.0 510.0,212.1 Q520.0,215.1 530.0,217.1 Q540.0,219.2 550.0,219.7 Q560.0,220.2 570.0,219.0 Q580.0,217.8 590.0,214.8 Q600.0,211.9 610.0,207.5 Q620.0,203.2 630.0,198.0 Q640.0,192.8 650.0,187.4 Q660.0,182.0 670.0,176.9 Q680.0,171.8 690.0,167.4 Q700.0,163.1 710.0,159.5 Q720.0,156.0 730.0,153.1 Q740.0,150.2 750.0,147.6 Q760.0,145.0 770.0,142.4 Q780.0,139.7 790.0,136.5 Q800.0,133.3 810.0,129.3 Q820.0,125.4 830.0,120.8 Q840.0,116.1 850.0,111.0 Q860.0,106.0 870.0,101.0 Q880.0,96.1 890.0,91.9 Q900.0,87.6 910.0,84.8 Q920.0,81.9 930.0,80.9 Q940.0,79.8 950.0,80.8 Q960.0,81.7 970.0,84.5 Q980.0,87.3 990.0,91.6 Q1000.0,95.8 1010.0,100.9 Q1020.0,106.0 1030.0,111.2 Q1040.0,116.4 1050.0,121.1 Q1060.0,125.8 1070.0,129.5 Q1080.0,133.3 1090.0,136.0 Q1100.0,138.6 1110.0,140.3 Q1120.0,142.0 1130.0,143.1 Q1140.0,144.2 1150.0,145.1 Q1160.0,146.1 1170.0,147.4 Q1180.0,148.6 1190.0,150.5 Q1200.0,152.4 1210.0,155.0 Q1220.0,157.6 1230.0,160.8 Q1240.0,163.9 1250.0,167.1 Q1260.0,170.4 1270.0,173.2 Q1280.0,176.1 1290.0,178.0 Q1300.0,179.9 1310.0,180.6 Q1320.0,181.2 1330.0,180.5 Q1340.0,179.7 1350.0,177.7 Q1360.0,175.7 1370.0,173.0 Q1380.0,170.2 1390.0,167.3 Q1400.0,164.4 1410.0,162.1 Q1420.0,159.8 1430.0,158.6 Q1440.0,157.4 1450.0,157.8 Q1460.0,158.2 1470.0,160.2 Q1480.0,162.3 1490.0,165.7 Q1500.0,169.2 1510.0,173.6 Q1520.0,178.0 1530.0,182.8 Q1540.0,187.6 1550.0,192.2 Q1560.0,196.7 1570.0,200.6 Q1580.0,204.4 1590.0,207.4 L1600,210.4 L1600,500 Z", "near": "M0,420 L0,195.1 Q0.0,195.1 10.0,191.5 Q20.0,187.9 30.0,182.5 Q40.0,177.1 50.0,170.8 Q60.0,164.4 70.0,158.2 Q80.0,151.9 90.0,146.5 Q100.0,141.1 110.0,136.8 Q120.0,132.6 130.0,129.3 Q140.0,126.0 150.0,123.1 Q160.0,120.2 170.0,117.0 Q180.0,113.8 190.0,109.9 Q200.0,106.1 210.0,101.5 Q220.0,97.0 230.0,92.4 Q240.0,87.7 250.0,83.9 Q260.0,80.1 270.0,77.9 Q280.0,75.8 290.0,76.1 Q300.0,76.3 310.0,79.0 Q320.0,81.7 330.0,86.4 Q340.0,91.0 350.0,96.7 Q360.0,102.3 370.0,107.8 Q380.0,113.3 390.0,117.8 Q400.0,122.3 410.0,125.4 Q420.0,128.4 430.0,130.1 Q440.0,131.8 450.0,132.8 Q460.0,133.8 470.0,134.8 Q480.0,135.8 490.0,137.5 Q500.0,139.2 510.0,141.8 Q520.0,144.4 530.0,147.6 Q540.0,150.8 550.0,153.9 Q560.0,157.0 570.0,159.2 Q580.0,161.5 590.0,162.2 Q600.0,162.9 610.0,162.1 Q620.0,161.2 630.0,159.2 Q640.0,157.2 650.0,155.0 Q660.0,152.7 670.0,151.2 Q680.0,149.7 690.0,149.9 Q700.0,150.0 710.0,152.2 Q720.0,154.4 730.0,158.3 Q740.0,162.3 750.0,167.3 Q760.0,172.4 770.0,177.5 Q780.0,182.6 790.0,186.8 Q800.0,191.1 810.0,193.9 Q820.0,196.8 830.0,198.3 Q840.0,199.8 850.0,200.5 Q860.0,201.1 870.0,201.5 Q880.0,201.9 890.0,202.8 Q900.0,203.6 910.0,205.1 Q920.0,206.5 930.0,208.3 Q940.0,210.1 950.0,211.5 Q960.0,212.9 970.0,213.0 Q980.0,213.1 990.0,211.2 Q1000.0,209.2 1010.0,204.9 Q1020.0,200.5 1030.0,194.1 Q1040.0,187.7 1050.0,180.0 Q1060.0,172.4 1070.0,164.6 Q1080.0,156.8 1090.0,149.9 Q1100.0,143.1 1110.0,137.8 Q1120.0,132.6 1130.0,129.1 Q1140.0,125.6 1150.0,123.5 Q1160.0,121.4 1170.0,119.9 Q1180.0,118.4 1190.0,116.8 Q1200.0,115.2 1210.0,113.0 Q1220.0,110.9 1230.0,108.3 Q1240.0,105.7 1250.0,103.2 Q1260.0,100.7 1270.0,99.0 Q1280.0,97.2 1290.0,97.1 Q1300.0,96.9 1310.0,98.6 Q1320.0,100.3 1330.0,103.6 Q1340.0,107.0 1350.0,111.2 Q1360.0,115.5 1370.0,119.6 Q1380.0,123.7 1390.0,126.7 Q1400.0,129.7 1410.0,130.9 Q1420.0,132.0 1430.0,131.4 Q1440.0,130.7 1450.0,128.6 Q1460.0,126.6 1470.0,124.1 Q1480.0,121.6 1490.0,119.6 Q1500.0,117.6 1510.0,116.7 Q1520.0,115.9 1530.0,116.5 Q1540.0,117.0 1550.0,118.6 Q1560.0,120.2 1570.0,122.2 Q1580.0,124.2 1590.0,125.9 L1600,127.6 L1600,420 Z", "fore": "M0,360 L0,112.4 Q0.0,112.4 10.0,106.0 Q20.0,99.6 30.0,93.8 Q40.0,87.9 50.0,84.4 Q60.0,80.9 70.0,80.7 Q80.0,80.6 90.0,83.3 Q100.0,86.0 110.0,89.9 Q120.0,93.8 130.0,96.8 Q140.0,99.7 150.0,100.3 Q160.0,100.9 170.0,99.0 Q180.0,97.0 190.0,93.7 Q200.0,90.3 210.0,87.3 Q220.0,84.3 230.0,82.9 Q240.0,81.5 250.0,81.9 Q260.0,82.2 270.0,83.3 Q280.0,84.3 290.0,84.4 Q300.0,84.5 310.0,82.6 Q320.0,80.6 330.0,76.6 Q340.0,72.6 350.0,68.0 Q360.0,63.5 370.0,60.3 Q380.0,57.2 390.0,57.3 Q400.0,57.4 410.0,61.1 Q420.0,64.9 430.0,71.4 Q440.0,77.9 450.0,85.2 Q460.0,92.6 470.0,98.8 Q480.0,105.1 490.0,109.5 Q500.0,113.9 510.0,116.7 Q520.0,119.6 530.0,122.4 Q540.0,125.1 550.0,129.0 Q560.0,132.9 570.0,138.5 Q580.0,144.0 590.0,150.2 Q600.0,156.5 610.0,161.6 Q620.0,166.8 630.0,169.0 Q640.0,171.3 650.0,169.8 Q660.0,168.3 670.0,163.8 Q680.0,159.2 690.0,153.4 Q700.0,147.5 710.0,142.5 Q720.0,137.5 730.0,134.7 Q740.0,132.0 750.0,131.4 Q760.0,130.9 770.0,131.4 Q780.0,131.9 790.0,131.8 Q800.0,131.7 810.0,129.9 Q820.0,128.1 830.0,124.8 Q840.0,121.5 850.0,117.9 Q860.0,114.3 870.0,112.2 Q880.0,110.0 890.0,110.4 Q900.0,110.8 910.0,113.4 Q920.0,116.1 930.0,119.5 Q940.0,123.0 950.0,125.1 Q960.0,127.2 970.0,126.4 Q980.0,125.6 990.0,121.6 Q1000.0,117.5 1010.0,111.3 Q1020.0,105.1 1030.0,98.7 Q1040.0,92.2 1050.0,87.3 Q1060.0,82.3 1070.0,79.5 Q1080.0,76.7 1090.0,75.4 Q1100.0,74.2 1110.0,73.0 Q1120.0,71.8 1130.0,69.4 Q1140.0,67.0 1150.0,63.2 Q1160.0,59.4 1170.0,55.1 Q1180.0,50.9 1190.0,48.1 Q1200.0,45.3 1210.0,45.7 Q1220.0,46.0 1230.0,50.2 Q1240.0,54.4 1250.0,61.5 Q1260.0,68.7 1270.0,76.8 Q1280.0,85.0 1290.0,92.0 Q1300.0,99.1 1310.0,103.8 Q1320.0,108.5 1330.0,110.9 Q1340.0,113.4 1350.0,114.9 Q1360.0,116.3 1370.0,118.4 Q1380.0,120.4 1390.0,123.9 Q1400.0,127.3 1410.0,131.8 Q1420.0,136.3 1430.0,140.5 Q1440.0,144.6 1450.0,146.6 Q1460.0,148.6 1470.0,147.6 Q1480.0,146.6 1490.0,142.9 Q1500.0,139.3 1510.0,134.7 Q1520.0,130.0 1530.0,126.5 Q1540.0,123.1 1550.0,122.3 Q1560.0,121.5 1570.0,123.6 Q1580.0,125.7 1590.0,129.4 L1600,133.2 L1600,360 Z"};
const ridge = (k, h, fill) => `<svg viewBox="0 0 1600 ${h}" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="${RIDGES[k]}" fill="${fill}"/></svg>`;

function landing() {
  return layout({ title: 'Deliver your work beautifully', bodyClass: 'landing', header: amNav(), scripts: ['/static/spiral.js', '/static/landing.js'], body: `
<section class="fs-hero light" data-header-theme="dark">
  <div class="fs-symbol">${SYMBOL('anim-hero')}</div>
  <h1 class="fs-title">Final work delivery for<br><span>photographers and directors.</span></h1>
  <div class="fs-aside">
    <p class="fs-mono">Upload the shoot. Send one private link. Your client streams, views and downloads in full quality.</p>
    <a class="fs-cta" href="/signup">Start delivering</a>
  </div>
</section>

<section class="scene" id="preview" data-header-theme="light" aria-labelledby="scene-title">
  <div class="scene-sky" aria-hidden="true"></div>
  <div class="scene-layer scene-far" aria-hidden="true"><div class="scene-px" data-speed="69">${ridge('far', 500, '#3b2a3a')}</div></div>
  <div class="scene-layer scene-near" aria-hidden="true"><div class="scene-px" data-speed="83">${ridge('near', 420, '#24191f')}</div></div>
  <div class="scene-copy">
    <span class="scene-chip">What your client sees</span>
    <h2 class="scene-title" id="scene-title">Every delivery opens<br>like a premiere.</h2>
    <p class="scene-sub">Full screen, on your cover, under your studio name. One private link, nothing to install.</p>
    <a class="fs-cta" href="/signup">Start delivering</a>
  </div>
  <div class="scene-mock-wrap"><div class="scene-px scene-mock" data-speed="80">
    <div class="mock-bar"><i></i><i></i><i></i><em>Private link · /d/golden-hour</em></div>
    <img src="/static/scene-delivery.jpg" alt="A ContentFlows delivery page: Golden Hour, Campaign Finals for Maya Rivers, with a Download all button" loading="lazy" decoding="async" width="1440" height="900">
  </div></div>
  <div class="scene-layer scene-fore" aria-hidden="true">${ridge('fore', 360, '#111113')}</div>
</section>

<section class="flow-sec" id="try" data-header-theme="light" data-spiral-host>
  <div class="spiral" data-spiral aria-hidden="true"><div class="spiral-world"></div></div>
  <div class="flow-core" id="flow-core">
    <input type="file" id="flow-input" multiple hidden>
    <span class="flow-halo" aria-hidden="true"></span>
    <button type="button" class="flow-pick" id="flow-pick" aria-label="Drop files or click to choose">
      <span class="flow-icon">${SYMBOL('anim-loader')}</span>
      <span class="flow-title" id="flow-title" aria-live="polite">Drop your files</span>
      <span class="flow-count" id="flow-count"></span>
    </button>
    <div class="flow-ready" id="flow-ready" hidden><a class="fs-cta" href="/signup">Send them</a></div>
  </div>
</section>

<div class="sec-stack">
<section class="lp lp-light" data-header-theme="dark" id="why">
  <div class="lp-inner">
    <p class="lp-label reveal">(01) Why ContentFlows</p>
    <h2 class="lp-statement" data-words>Your work leaves the studio <span>exactly as you made it. No compression, no watermarks, no surprises for your client.</span></h2>
  </div>
  <div class="lp-inner pillar-track">
  <div class="pillar-grid">
    <article class="pillar reveal" id="quality">
      <div class="pv pv-quality" aria-hidden="true">
        <div class="pvq-row"><em>Original</em><span>campaign_031.tif</span><b>248.6 MB</b></div>
        <div class="pvq-track"><i></i></div>
        <div class="pvq-row out"><em>Delivered</em><span>campaign_031.tif</span><b>248.6 MB</b></div>
        <span class="pvq-badge">Identical</span>
      </div>
      <span class="pillar-num">01 / Quality</span>
      <h3>Not a single pixel lost.</h3>
      <p>Original files in, original files out.</p>
    </article>
    <article class="pillar reveal" id="speed">
      <div class="pv pv-speed" aria-hidden="true">
        <div class="pvs-row"><span>hero_cut_4K.mov</span><i style="--t:1.9s"></i></div>
        <div class="pvs-row"><span>campaign_031.tif</span><i style="--t:1.2s"></i></div>
        <div class="pvs-row"><span>bts_selects.zip</span><i style="--t:1.6s"></i></div>
        <span class="pvs-chip">Link ready</span>
      </div>
      <span class="pillar-num">02 / Speed</span>
      <h3>From export to inbox in minutes.</h3>
      <p>Files upload side by side. The link is ready instantly.</p>
    </article>
    <article class="pillar reveal" id="easy">
      <div class="pv pv-easy" aria-hidden="true">
        <span class="pve-link">contentflows.app/d/golden-hour</span>
        <div class="pve-grid"><i class="g1"></i><i class="g2"></i><i class="g3"></i><i class="g4"></i></div>
        <span class="pve-tap"></span>
      </div>
      <span class="pillar-num">03 / Easy for clients</span>
      <h3>One link. Nothing to install.</h3>
      <p>No account, no app. Opens on any device.</p>
    </article>
  </div>
  </div>
</section>

<section class="lp lp-dark" data-header-theme="light" id="professional">
  <div class="lp-inner split">
    <div class="reveal">
      <p class="lp-label">(02) Professional by default</p>
      <h2 class="lp-heading">The final impression of every project, done right.</h2>
      <p class="lp-body">Each delivery opens full screen on your cover image or a looping clip from the film, under your studio name, with a personal note to your client. It looks like your work, because it is your work.</p>
      <ul class="check-list">
        <li>Your studio name, cover and message on every delivery</li>
        <li>Password protection and expiry dates</li>
        <li>See when your client views and downloads</li>
        <li>Switch off downloads or replace a link in one click</li>
      </ul>
    </div>
    <div class="mock reveal" data-speed="90" aria-hidden="true">
      <div class="mock-bar"><i></i><i></i><i></i><em>Private link · /d/golden-hour</em></div>
      <div class="mock-hero">
        <div class="mock-title">Golden Hour Campaign<br><span>for Maya Rivers.</span></div>
        <div class="mock-cta">Download all</div>
      </div>
      <div class="mock-stats">
        <div><span>Status</span><b>Viewed 2 min ago</b></div>
        <div><span>Downloads</span><b>14 files</b></div>
        <div><span>Access</span><b>Password · Dec 1</b></div>
      </div>
    </div>
  </div>
  <div class="lp-inner fact-grid">
    <div class="reveal"><b>0%</b><span>Compression on your files</span></div>
    <div class="reveal"><b>10 GB</b><span>Maximum size per file</span></div>
    <div class="reveal"><b>1 link</b><span>For the whole delivery</span></div>
    <div class="reveal"><b>0</b><span>Accounts your client needs</span></div>
  </div>
</section>

<section class="lp lp-light" data-header-theme="dark" id="how">
  <div class="lp-inner">
    <p class="lp-label reveal">(03) How it works</p>
    <h2 class="lp-heading reveal">Three steps. No learning curve.</h2>
    <ol class="steps">
      <li class="reveal"><span>01</span><h3>Create a delivery</h3><p>Name the project, pick the type and add your client. Your private link is ready immediately.</p></li>
      <li class="reveal"><span>02</span><h3>Drop in the finals</h3><p>Photos, cuts, masters, audio. Thumbnails and video previews are made for you.</p></li>
      <li class="reveal"><span>03</span><h3>Send one link</h3><p>Your client views, streams and downloads. You see when they open it.</p></li>
    </ol>
  </div>
</section>

<section class="lp lp-dark lp-new" data-header-theme="light" id="new">
  <div class="lp-inner">
    <p class="lp-label reveal">(04) New in ContentFlows</p>
    <h2 class="lp-heading reveal">Less busywork. <span>More time behind the camera.</span></h2>
  </div>
  <div class="lp-inner new-brands reveal" aria-label="Works together">
    <a class="nb-tile" href="/signup"><span class="nb-logo">${LOGO}</span><span class="nb-cap">Deliver your work</span></a>
    <span class="nb-plus" aria-hidden="true">+</span>
    <a class="nb-tile" href="${VAULT_SITE}" target="_blank" rel="noopener"><span class="nb-logo">${VAULT_LOGO}</span><span class="nb-cap">Store every shoot · vaultcontentflows.com</span></a>
  </div>
  <div class="lp-inner new-grid">
    <article class="new-card reveal" id="connect-ai">
      <div class="nv nv-ai" data-speed="93" aria-hidden="true">
        <div class="nva-msg you">Create a photoshoot delivery for Ana López, add the photos from this Dropbox link and send me the link.</div>
        <div class="nva-msg ai">
          <span class="nva-tool">${SYMBOL()}<em>ContentFlows</em><b>3 actions</b></span>
          <p>Done. 48 photos added to <b>Ana López — Editorial</b>.</p>
          <span class="nva-link">contentflows.app/d/ana-lopez</span>
        </div>
      </div>
      <span class="pillar-num"><span class="new-pill">New</span> Connect AI</span>
      <h3>Just ask your AI assistant.</h3>
      <p>Connect ContentFlows to Claude, ChatGPT or Cursor. Create deliveries, add files from links, set passwords and expiry dates, and see who downloaded, all by asking.</p>
      <a class="fs-cta new-cta" href="/signup">Connect your AI</a>
    </article>
    <article class="new-card reveal" id="vault">
      <div class="nv nv-vault" data-speed="88" aria-hidden="true">
        <div class="nvv-head"><em>Add from Vault</em><span>Vault / 2026 / Golden Hour</span></div>
        <div class="nvv-row on"><i></i><span>hero_cut_4K.mov</span><b>8.4 GB</b></div>
        <div class="nvv-row on"><i></i><span>campaign_031.tif</span><b>248.6 MB</b></div>
        <div class="nvv-row"><i></i><span>bts_selects.zip</span><b>2.1 GB</b></div>
        <div class="nvv-row on"><i></i><span>poster_final.jpg</span><b>18.2 MB</b></div>
        <div class="nvv-foot"><span>3 files · server to server</span><b>Add files</b></div>
      </div>
      <span class="pillar-num"><span class="new-pill">New</span> ContentFlows Vault</span>
      <h3>Your archive, one click from every delivery.</h3>
      <p>Keep every shoot in your Vault and pull the finals into any delivery. Files copy at full quality, server to server, so big videos never go through your computer.</p>
      <a class="fs-cta new-cta ghost" href="${VAULT_SITE}" target="_blank" rel="noopener">Explore the Vault</a>
    </article>
  </div>
</section>

${homePricing()}
</div>

<section class="arch" aria-hidden="true"><div class="arch-layer"><img src="/static/arch.jpg" alt="" decoding="async"></div></section>
<footer class="end" data-header-theme="light">
  <div class="end-inner">
    <p class="lp-label">(06) Start delivering</p>
    <h2 class="end-title">Deliver your next project<br><span>the way it deserves.</span></h2>
    <p class="end-sub">Create your studio in under a minute. Send your first delivery today.</p>
    <a class="fs-cta" href="/signup">Start delivering</a>
    <div class="end-rule"></div>
    <nav class="end-links" aria-label="Footer"><a href="/signup">Sign up</a><a href="/login">Log in</a><a href="#why">Why us</a><a href="#how">How it works</a><a href="#new">AI and Vault</a><a href="#pricing">Pricing</a></nav>
  </div>
  <div class="end-foot"><a class="foot-logo" href="/" aria-label="ContentFlows home">${LOGO}</a><a class="foot-vault" href="${VAULT_SITE}" target="_blank" rel="noopener" aria-label="Vault Me">${VAULT_LOGO}</a><span class="fs-mono">Final work delivery for creatives</span></div>
</footer>` });
}

// plan: a paid plan picked on the home page. It rides along through sign up or log in, then
// the creator lands on the plans page to choose monthly or yearly.
function authForm({ mode, error, values = {}, plan }) {
  const signup = mode === 'signup';
  const picked = PLANS[plan] && plan !== 'free' ? PLANS[plan] : null;
  const q = picked ? `?plan=${picked.id}` : '';
  return layout({ title: signup ? 'Sign up' : 'Log in', bodyClass: 'auth', body: `
<main class="auth-card">
  <a class="brand" href="/" aria-label="ContentFlows home">${LOGO}</a>
  <h1>${signup ? 'Create your studio' : 'Welcome back'}</h1>
  ${picked ? `<p class="muted">${signup ? 'Next' : 'After you log in'}, choose monthly or yearly billing for ${picked.name}.</p>` : ''}
  ${error ? `<p class="error">${esc(error)}</p>` : ''}
  <form method="post" action="/${mode}">${picked ? `<input type="hidden" name="plan" value="${picked.id}">` : ''}
    ${signup ? `<label>Your name<input name="name" required value="${esc(values.name)}"></label>
    <label>Brand/Studio name <span class="muted">(shown to clients)</span><input name="studio" value="${esc(values.studio)}"></label>` : ''}
    <label>Email<input type="email" name="email" required value="${esc(values.email)}"></label>
    <label>Password<input type="password" name="password" required minlength="${signup ? 8 : 1}"></label>
    <button class="btn block">${signup ? 'Create account' : 'Log in'}</button>
  </form>
  <p class="muted center">${signup ? `Already have an account? <a href="/login${q}">Log in</a>` : `New here? <a href="/signup${q}">Create an account</a>`}</p>
</main>` });
}

// How much of the creator's plan is in use: a bar, the numbers, and what to do when it's nearly full.
function storageMeter({ used, plan }, { compact = false } = {}) {
  if (plan.limit === Infinity) {
    return `<div class="meter${compact ? ' compact' : ''}"><div class="meter-top"><span><b>${fmtSize(used)}</b> stored</span><span class="muted small">Owner account · no storage limit</span></div></div>`;
  }
  const pct = Math.min(100, (used / plan.limit) * 100);
  const state = used >= plan.limit ? ' over' : pct >= 85 ? ' near' : '';
  const note = used > plan.limit ? `You're over your ${plan.name} plan by ${fmtSize(used - plan.limit)}. New uploads are paused until you upgrade or delete files.`
    : used === plan.limit ? `Your ${plan.name} plan is full. Upgrade or delete files to keep uploading.`
    : pct >= 85 ? `${fmtSize(plan.limit - used)} left on your ${plan.name} plan.` : '';
  return `<div class="meter${state}${compact ? ' compact' : ''}">
    <div class="meter-top"><span><b>${fmtSize(used)}</b> of ${planSize(plan.limit)} used</span>
      <span class="muted small">${esc(plan.name)} plan · <a href="/pricing">${plan.id === 'studio' ? 'Plans' : 'Get more space'}</a></span></div>
    <div class="meter-bar" role="meter" aria-label="Storage used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct.toFixed(0)}"><i style="width:${Math.max(pct, used > 0 ? 1 : 0).toFixed(2)}%"></i></div>
    ${note ? `<p class="meter-note small">${note}</p>` : ''}
  </div>`;
}

// The opt-in switch for auto-delete and its countdown length, on the New delivery form and in Settings.
function autoDeleteField(p) {
  return `<div class="auto-delete-field">
    <label class="check"><input type="checkbox" name="auto_delete" ${p.auto_delete ? 'checked' : ''}> Delete this delivery and its files after the client downloads</label>
    <label class="days">Countdown <input type="number" name="auto_delete_days" min="1" max="${retention.MAX_DAYS}" step="1" value="${retention.daysOf(p)}" aria-label="Days after the first download"> days after the client's first download${p.auto_delete && p.delete_at ? ` <span class="muted">(deletes ${fmtDate(p.delete_at)})</span>` : ''}</label>
  </div>`;
}

// The creator's Vault (their storage platform). Overridable so a self-hosted Vault can be linked instead.
const VAULT_SITE = (process.env.VAULT_SITE_URL || 'https://www.vaultcontentflows.com').replace(/\/$/, '');

// Dashboard card telling creators about Add from Vault. Shown until they connect a Vault or close it.
const vaultPromo = () => `<section class="vault-promo" id="vault-promo" aria-labelledby="vault-promo-title">
    <div class="vp-mark" aria-hidden="true">${SYMBOL()}</div>
    <div class="vp-copy">
      <p class="vp-eyebrow"><span class="new-pill">New</span> ContentFlows Vault</p>
      <h2 id="vault-promo-title">Add files straight from your Vault</h2>
      <p class="muted">Connect your Vault once and every delivery gets an <b>Add from Vault</b> button. Files copy over at full quality, server to server, so big videos never go through your computer.</p>
      <div class="vp-actions">
        <a class="btn" href="/connect#vault">Connect your Vault</a>
        <a class="btn ghost" href="${VAULT_SITE}" target="_blank" rel="noopener">Open the Vault</a>
      </div>
    </div>
    <form method="post" action="/vault-promo/hide" class="vp-close" data-vault-promo-hide>
      <button class="vp-x" aria-label="Hide this">×</button>
    </form>
  </section>
  <script>(() => { const f = document.querySelector('[data-vault-promo-hide]'); if (!f) return;
    f.addEventListener('submit', (e) => { e.preventDefault(); document.getElementById('vault-promo').remove();
      fetch(f.action, { method: 'POST', headers: { Accept: 'application/json' } }).catch(() => {}); }); })();</script>`;

// Initials for a profile with no photo yet: "Lumen Studio" → "LS".
const initials = (s) => String(s || '').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || 'CF';
const CAMERA = '<svg class="ui-ico" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
const fmtCount = (n) => (n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n));

// A file picker that uploads the moment a photo is chosen, from the Deliveries page.
const photoPicker = (kind, label, cls) => `<form method="post" action="/profile/photo" enctype="multipart/form-data" class="photo-form ${cls}">
    <input type="hidden" name="kind" value="${kind}"><input type="hidden" name="back" value="dashboard">
    <label class="photo-pick" title="${label}">${CAMERA}<span>${label}</span><input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required hidden></label>
  </form>`;

// The top of the Deliveries page, laid out like a profile: header photo, profile photo, name, bio, numbers.
function profileHero(user, projects, usage) {
  const name = user.studio || user.name;
  const downloads = projects.reduce((n, p) => n + (p.download_count || 0), 0);
  const views = projects.reduce((n, p) => n + (p.view_count || 0), 0);
  const stored = usage ? usage.used : projects.reduce((n, p) => n + (p.total_size || 0), 0);
  const stat = (v, l) => `<li><b>${v}</b><span>${l}</span></li>`;
  return `<section class="ph" aria-label="Your profile">
    <div class="ph-cover${user.header_photo ? '' : ' empty'}">
      ${user.header_photo ? `<img src="/brand/${esc(user.header_photo)}" alt="">` : ''}
      ${photoPicker('header', user.header_photo ? 'Change header' : 'Add header photo', 'ph-cover-edit')}
    </div>
    <div class="ph-bar">
      <div class="ph-avatar">
        ${user.avatar ? `<img src="/brand/${esc(user.avatar)}" alt="${esc(name)}">` : `<span class="ph-initials" aria-hidden="true">${esc(initials(name))}</span>`}
        ${photoPicker('avatar', user.avatar ? 'Change profile photo' : 'Add profile photo', 'ph-avatar-edit')}
      </div>
      <div class="ph-id">
        <h1>${esc(name)}</h1>
        ${user.bio ? `<p class="ph-bio">${esc(user.bio)}</p>` : '<p class="ph-bio muted"><a class="link" href="/profile#look">Add a short bio</a> so clients know who you are</p>'}
      </div>
      <div class="ph-actions">
        <a class="btn ghost" href="/profile#look">Edit profile</a>
        <a class="btn ghost" href="/portfolio">Portfolio</a>
        <a class="btn" href="#new">New delivery</a>
      </div>
    </div>
    <ul class="ph-stats">
      ${stat(projects.length, projects.length === 1 ? 'Delivery' : 'Deliveries')}
      ${stat(fmtSize(stored).replace(/\.0 /, ' '), 'Stored')}
      ${stat(fmtCount(downloads), downloads === 1 ? 'Download' : 'Downloads')}
      ${stat(fmtCount(views), views === 1 ? 'View' : 'Views')}
    </ul>
  </section>`;
}

function dashboard({ user, projects, usage, vaultPromo: showVaultPromo }) {
  const unlimited = usage && usage.plan.limit === Infinity;
  return layout({ title: 'Deliveries', user, current: '/dashboard', bodyClass: 'home-profile', scripts: ['/static/profile.js'], body: `
<main class="wrap">
  ${profileHero(user, projects, usage)}
  ${usage && !unlimited ? storageMeter(usage) : ''}
  ${showVaultPromo ? vaultPromo() : ''}
  <div class="ph-section-head"><h2>Deliveries</h2>${projects.length ? `<span class="muted small">${projects.length} project${projects.length === 1 ? '' : 's'}</span>` : ''}</div>
  ${projects.length ? `<div class="cards">${projects.map((p) => `
    <a class="card" href="/projects/${p.id}">
      <div class="cover">${p.cover_thumb ? `<img src="/d/${p.share_token}/thumb/${p.cover_id}" alt="">` : '<div class="cover-empty"></div>'}</div>
      <div class="card-body"><span class="tag">${esc(TYPES[p.type] || p.type)}</span>
      <h3>${esc(p.title)}</h3>
      <p class="muted">${esc(p.client_name || 'No client set')} · ${p.asset_count} file${p.asset_count === 1 ? '' : 's'} · ${fmtSize(p.total_size || 0)}</p>
      <p class="muted small">${p.download_count} download${p.download_count === 1 ? '' : 's'} · ${p.view_count} view${p.view_count === 1 ? '' : 's'}</p>
      ${p.auto_delete && p.delete_at ? `<p class="small deleting">Deletes ${fmtDate(p.delete_at)}</p>` : ''}</div>
    </a>`).join('')}</div>`
  : `<div class="empty"><h2>No deliveries yet</h2><p class="muted">Create a delivery, upload the finals, and send your client the link.</p></div>`}
</main>
<dialog id="new"><form method="post" action="/projects" class="stack">
  <h2>New delivery</h2>
  <label>Title<input name="title" required placeholder="Summer campaign — finals"></label>
  <label>Type<select name="type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
  <div class="row"><label>Client name<input name="client_name"></label><label>Client email<input type="email" name="client_email"></label></div>
  ${autoDeleteField({ auto_delete: 0 })}
  <div class="row form-end"><button type="button" class="btn ghost" onclick="this.closest('dialog').close(); history.replaceState(null, '', location.pathname)">Cancel</button><button class="btn">Create</button></div>
</form></dialog>
<script>(() => { const d = document.getElementById('new');
  const sync = () => { if (location.hash === '#new' && !d.open) d.showModal(); };
  addEventListener('hashchange', sync); sync();
  d.addEventListener('close', () => location.hash === '#new' && history.replaceState(null, '', location.pathname)); })();</script>` });
}

// How the files inside a folder can be ordered. The creator picks one per folder; the client sees the same order.
const SORTS = {
  custom: 'Custom order',
  name: 'Name A–Z',
  name_desc: 'Name Z–A',
  newest: 'Newest first',
  oldest: 'Oldest first',
  kind: 'Kind',
  size: 'Largest first',
};
// A folder's order when the creator hasn't picked one: folders by name (files upload a few at a time and
// land out of order, so name matches the uploader's computer); loose files in upload order.
const sortOf = (sorts, folder) => (SORTS[sorts[folder]] ? sorts[folder] : folder ? 'name' : 'custom');
const KIND_RANK = { image: 0, video: 1, audio: 2, file: 3 };
const byName = (a, b) => a.original_name.localeCompare(b.original_name, undefined, { numeric: true, sensitivity: 'base' });
const byUpload = (a, b) => (a.position - b.position) || (a.id - b.id);
const added = (a) => a.created_at || '';
const extOf = (a) => (a.original_name.includes('.') ? a.original_name.split('.').pop().toLowerCase() : '');
const SORT_FNS = {
  custom: byUpload,
  name: (a, b) => byName(a, b) || byUpload(a, b),
  name_desc: (a, b) => byName(b, a) || byUpload(a, b),
  newest: (a, b) => added(b).localeCompare(added(a)) || (b.id - a.id),
  oldest: (a, b) => added(a).localeCompare(added(b)) || (a.id - b.id),
  kind: (a, b) => ((KIND_RANK[a.kind] ?? 9) - (KIND_RANK[b.kind] ?? 9)) || extOf(a).localeCompare(extOf(b)) || byName(a, b),
  size: (a, b) => (b.size - a.size) || byName(a, b),
};
const sortFiles = (items, mode) => [...items].sort(SORT_FNS[mode] || byUpload);

// Files grouped by the folder they were uploaded in: loose files first, then each folder in the
// order its first file arrived. Folder paths show as "BTS / Raw".
// Folders listed in `keep` (made by hand on the project page) show even while empty.
// `order` is the creator's chosen folder order; folders not in it follow, in upload order.
// `sorts` maps a folder ('' = loose files) to how its files are ordered (see SORTS).
function byFolder(assets, keep = [], order = [], sorts = {}) {
  const groups = new Map([['', []]]);
  for (const a of assets) {
    const f = a.folder || '';
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f).push(a);
  }
  for (const f of keep) if (!groups.has(f)) groups.set(f, []);
  const rank = (f) => (f === '' ? -1 : order.includes(f) ? order.indexOf(f) : Infinity);
  return [...groups].filter(([folder, items]) => items.length || (folder && keep.includes(folder)))
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([folder, items]) => { const sort = sortOf(sorts, folder); return { folder, label: folder.split('/').join(' / '), sort, items: sortFiles(items, sort) }; });
}
// Small line icons for the Files tools and folder menus.
const ico = (d) => `<svg class="ui-ico" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const UI_ICON = {
  collapse: ico('<path d="m7 9 5-5 5 5M7 15l5 5 5-5"/>'),
  check: ico('<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8.5 12 2.5 2.5 4.5-5"/>'),
  folderPlus: ico('<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/><path d="M12 10.5v6M9 13.5h6"/>'),
  move: ico('<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/><path d="M9 13.5h6M12.5 11l2.5 2.5-2.5 2.5"/>'),
  dots: ico('<circle cx="5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="19" cy="12" r="1.2" fill="currentColor"/>'),
  pen: ico('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
  link: ico('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  sort: ico('<path d="M7 5v14M4 16l3 3 3-3M17 19V5M14 8l3-3 3 3"/>'),
  trash: ico('<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13"/>'),
  close: ico('<path d="M6 6l12 12M18 6 6 18"/>'),
  up: ico('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  down: ico('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  viewGrid: ico('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'),
  viewSmall: ico('<rect x="3.5" y="3.5" width="4.5" height="4.5" rx="1"/><rect x="9.75" y="3.5" width="4.5" height="4.5" rx="1"/><rect x="16" y="3.5" width="4.5" height="4.5" rx="1"/><rect x="3.5" y="9.75" width="4.5" height="4.5" rx="1"/><rect x="9.75" y="9.75" width="4.5" height="4.5" rx="1"/><rect x="16" y="9.75" width="4.5" height="4.5" rx="1"/><rect x="3.5" y="16" width="4.5" height="4.5" rx="1"/><rect x="9.75" y="16" width="4.5" height="4.5" rx="1"/><rect x="16" y="16" width="4.5" height="4.5" rx="1"/>'),
  viewList: ico('<rect x="3.5" y="5" width="4" height="4" rx="1"/><rect x="3.5" y="15" width="4" height="4" rx="1"/><path d="M11 7h9.5M11 17h9.5"/>'),
};
// How the creator sees their files: big thumbnails (the default), small thumbnails, or a list with full names.
// The choice is kept on this device (see files.js) and set before the files draw, so the page doesn't jump.
const FILE_VIEWS = [['grid', 'Large thumbnails', 'viewGrid'], ['small', 'Small thumbnails', 'viewSmall'], ['list', 'List', 'viewList']];
const viewSwitch = () => `<div class="view-switch" role="group" aria-label="Show files as"><span class="muted small">View</span>
  <span class="view-btns">${FILE_VIEWS.map(([k, label, icon]) => `<button type="button" class="view-btn" data-view="${k}" aria-pressed="${k === 'grid'}" title="${label}" aria-label="${label}">${UI_ICON[icon]}</button>`).join('')}</span></div>`;
const KIND_LABEL = { image: 'Photo', video: 'Video', audio: 'Audio', file: 'File' };
// The creator's "Sort" menu for one folder ('' = loose files). Changing it saves right away.
const sortMenu = (p, g) => `<form method="post" action="/projects/${p.id}/folders/sort" class="folder-sort">
  <input type="hidden" name="folder" value="${esc(g.folder)}">
  <label><span class="muted small">Sort</span>
  <select name="sort" data-autosubmit aria-label="Sort the files in ${esc(g.label || 'No folder')}">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}"${g.sort === k ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
  <noscript><button class="btn ghost small">Sort</button></noscript>
</form>`;
const CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const FOLDER_ICON = '<svg class="folder-ico" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2.2h8.4A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';

// "Email it to the client" under the delivery link: sends the link from the app, branded with the studio's name or logo.
const MAIL_ERRORS = {
  off: 'Email is not set up on this site yet.',
  empty: 'Add the client\'s email address.',
  invalid: 'One of those doesn\'t look like an email address.',
  many: 'Send to 5 addresses at most at a time.',
  limit: 'You\'ve reached today\'s email limit. Copy the link and send it yourself, or try again tomorrow.',
  failed: 'The email didn\'t go out. Try again in a minute, or copy the link and send it yourself.',
  unverified: 'Confirm your own email first, then send the link.',
  busy: 'Email sending is paused for today. Copy the link and send it yourself.',
};
function mailBox(p, mail) {
  const last = p.emailed_at ? `Last emailed to ${esc(p.emailed_to)} on ${fmtDate(p.emailed_at)}` : '';
  const status = mail.sent ? `<p class="ok small">Sent. ${esc(p.emailed_to || '')} will get the link in a moment.</p>`
    : mail.error ? `<p class="q-error">${esc(MAIL_ERRORS[mail.error] || MAIL_ERRORS.failed)}</p>`
    : last ? `<p class="muted small">${last}</p>` : '';
  if (!mail.enabled) return `<div class="share-mail is-off"><p class="muted small">Sending the link by email turns on once the site's email service is set up${mail.partlySet ? ` (missing ${esc(mail.partlySet.join(', '))})` : ''}.</p>${status}</div>`;
  if (!mail.verified) return `<div class="share-mail is-off"><p class="muted small">To email the link from here, first confirm your own email (${esc(mail.email)}). Open the link we sent you, or get a new one.</p>
    <form method="post" action="/profile/verify"><button class="btn ghost small">Send confirmation link</button></form>${status}</div>`;
  return `<form class="share-mail" method="post" action="/projects/${p.id}/email">
    <label for="mail-to" class="small">Email the link to your client</label>
    <div class="copy"><input id="mail-to" name="to" type="text" inputmode="email" autocomplete="off" value="${esc(p.client_email || '')}" placeholder="client@email.com" required aria-describedby="mail-hint">
    <button class="btn">${p.emailed_at ? 'Send again' : 'Send'}</button></div>
    <p class="muted small" id="mail-hint">Your brand name and message go with it. Separate up to ${mail.maxTo || 5} addresses with commas. Replies come to you.${p.password_hash ? ' The password is not included.' : ''}</p>
    ${status}
  </form>`;
}

// On a delivery's page: whether it's in the creator's portfolio, with a way in or out.
function portfolioCard(p, pf) {
  if (!pf) return '';
  if (pf.work) return `<section class="pf-strip-card"><span class="pf-strip-ic">${APP_ICONS.portfolio}</span><div><b>In your portfolio${pf.work.visible ? '' : ' (hidden)'}</b>
    <p class="muted small">${pf.work.item_count} file${pf.work.item_count === 1 ? '' : 's'} picked. They stay in your portfolio even if this delivery is deleted.</p></div>
    <a class="btn ghost small" href="/portfolio/works/${pf.work.id}">Edit in portfolio</a></section>`;
  if (!pf.visual) return '';
  return `<section class="pf-strip-card"><span class="pf-strip-ic">${APP_ICONS.portfolio}</span><div><b>Show this in your portfolio</b>
    <p class="muted small">Adds a cover and up to 12 photos and films to the page you share with new clients. The client's name stays hidden.</p></div>
    <form method="post" action="/portfolio/add/${p.id}"><input type="hidden" name="back" value="work"><button class="btn ghost small">Add to portfolio</button></form></section>`;
}

function projectPage({ user, project: p, assets, folders = [], collapsed = [], folderLinks = {}, folderOrder = [], sorts = {}, stats, origin, saved, notice, mail = {}, direct, storageMissing, usage, vault, portfolio }) {
  const link = `${origin}/d/${p.share_token}`;
  const left = usage && usage.plan.limit !== Infinity ? usage.plan.limit - usage.used : null;
  return layout({ title: p.title, user, current: '/dashboard', scripts: ['/static/spiral.js', '/static/upload.js', '/static/files.js', '/static/vault.js'], body: `
<main class="wrap">
  <a class="back" href="/dashboard">← All deliveries</a>
  <div class="page-head"><div><span class="tag">${esc(TYPES[p.type] || p.type)}</span><h1>${esc(p.title)}</h1>
  <p class="muted">${esc(p.client_name || 'No client set')}${p.client_email ? ` · ${esc(p.client_email)}` : ''}</p></div>
  <a class="btn ghost" href="/d/${p.share_token}" target="_blank">Preview as client</a></div>

  <section class="share" id="share">
    <div><h3>Delivery link</h3><p class="muted small">${p.password_hash ? 'Password protected' : 'Anyone with the link can view'}${p.expires_at ? ` · expires ${fmtDate(p.expires_at)}` : ''}${p.allow_download ? '' : ' · downloads off'}${p.auto_delete && !p.delete_at ? ` · deletes ${retention.daysText(retention.daysOf(p))} after the client's first download` : ''}</p></div>
    ${p.auto_delete && p.delete_at ? `<div class="auto-delete">
      <p><b>Deletes ${fmtDate(p.delete_at)}.</b> Your client downloaded this delivery, so it and all its files will be removed for good on ${fmtDate(p.delete_at)}.</p>
      <form method="post" action="/projects/${p.id}/keep"><button class="btn ghost small">Keep this delivery</button></form>
    </div>` : ''}
    <div class="copy"><input readonly value="${esc(link)}" id="share-link"><button class="btn" data-copy="#share-link">Copy</button></div>
    <div class="stats"><div><b>${stats.views}</b><span>views</span></div><div><b>${stats.downloads}</b><span>downloads</span></div><div><b>${stats.last ? fmtDate(stats.last) : '—'}</b><span>last activity</span></div></div>
    ${mailBox(p, mail)}
  </section>

  ${portfolioCard(p, portfolio)}

  <section>
    <div id="drop" class="drop has-spiral" data-project="${p.id}"${direct ? ' data-direct="1"' : ''} data-spiral-host>
      <div class="spiral" data-spiral data-count="22" data-size=".75" aria-hidden="true"><div class="spiral-world"></div></div>
      <div class="drop-body">
        <input type="file" id="file-input" multiple hidden>
        <input type="file" id="folder-input" webkitdirectory multiple hidden>
        <p><b>Drop files or folders here</b> or browse <button class="link" type="button" onclick="document.getElementById('file-input').click()">files</button> · <button class="link" type="button" onclick="document.getElementById('folder-input').click()">a folder</button></p>
        <p class="muted small">Photos, videos, audio, or any final files${direct ? ' · sent straight to cloud storage' : ''}${left > 0 ? ` · ${fmtSize(left)} left on your plan` : ''}</p>
        <p class="vault-open-row">${vault ? '<button class="btn ghost small" type="button" data-vault-open>Add from Vault</button>' : '<span class="new-pill">New</span> <a class="link small" href="/connect#vault">Connect your Vault</a> <span class="muted small">to add files from it</span>'}</p>
        ${left !== null && left <= 0 ? `<p class="q-error">Your ${esc(usage.plan.name)} plan is full, so new files can't be added. <a href="/pricing">See plans</a> or delete files you no longer need.</p>` : ''}
        ${storageMissing ? `<p class="q-error">Cloud storage is off because ${esc(storageMissing.join(', '))} ${storageMissing.length === 1 ? 'is' : 'are'} not set in the server's variables.</p>` : ''}
        <div class="uploading" id="uploading" hidden>${SYMBOL('anim-loader')}<span id="uploading-text">Uploading</span></div>
        <div id="queue"></div>
      </div>
    </div>
  </section>

  ${vault ? `<dialog class="vault-picker" id="vault-picker" data-project="${p.id}">
    <div class="vp-head"><h3>Add from Vault</h3><button class="link" type="button" data-vault-close aria-label="Close">Close</button></div>
    <nav class="vp-path" aria-label="Vault folders"></nav>
    <div class="vp-list" aria-live="polite"></div>
    <div class="vp-foot">
      <label class="vp-folder">Put in <select name="folder"><option value="">No folder</option>${[...new Set(folders.concat(assets.map((a) => a.folder).filter(Boolean)))].sort().map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}</select></label>
      <button class="btn" type="button" data-vault-add disabled>Add files</button>
    </div>
    <div class="vp-progress" hidden></div>
  </dialog>` : ''}

  <section id="files" data-base="/projects/${p.id}" data-view="grid">
    <script>try { const v = localStorage.getItem('cf-files-view'); if (['small', 'list'].includes(v)) document.currentScript.parentNode.dataset.view = v; } catch (e) {}</script>
    <div class="files-head">
      <h2>Files <span class="muted">${assets.length}</span></h2>
      <div class="files-tools">
        ${folders.length || assets.some((a) => a.folder) ? `<button class="tool-btn" type="button" data-fold-all title="Close or open every folder">${UI_ICON.collapse}<span>Close all</span></button>` : ''}
        ${assets.length ? `<button class="tool-btn" type="button" data-select-all title="Select every file">${UI_ICON.check}<span>Select all</span></button>` : ''}
        <button class="tool-btn strong" type="button" data-new-folder aria-expanded="false" aria-controls="new-folder">${UI_ICON.folderPlus}<span>New folder</span></button>
      </div>
    </div>
    <form method="post" action="/projects/${p.id}/folders" class="new-folder" id="new-folder" hidden>
      <input name="name" placeholder="Folder name" maxlength="100" required aria-label="New folder name">
      <button class="btn small">Create</button>
      <button class="link small" type="button" data-new-folder-cancel>Cancel</button>
    </form>
    ${notice ? `<p class="ok files-notice">${esc(notice)}</p>` : ''}
    ${(() => {
      const groups = byFolder(assets, folders, folderOrder, sorts);
      if (!groups.length) return '<p class="muted">No files uploaded yet.</p>';
      const anyFolder = groups.some((g) => g.folder);
      // With folders around, "No folder" is always in the page so files can be dragged back out.
      // While it's empty it only shows during a drag.
      if (anyFolder && groups[0].folder) groups.unshift({ folder: '', label: '', sort: sortOf(sorts, ''), items: [] });
      // Without folders there's no folder bar, so the loose files' Sort menu sits with the tools above.
      const sortsUp = !anyFolder;
      const firstFolder = groups.find((x) => x.folder), lastGroup = groups[groups.length - 1];
      // Folder tabs: "All" shows every folder; a folder's tab shows only that folder. Drag files onto a tab to move them there.
      const tabs = anyFolder ? `<div class="folder-tabs" role="tablist" aria-label="Folders">
        <button class="ftab" type="button" role="tab" data-tab="__all">All <span>${assets.length}</span></button>
        ${groups.map((g) => `<button class="ftab${!g.folder && !g.items.length ? ' loose-empty' : ''}" type="button" role="tab" data-tab="${esc(g.folder)}" data-folder="${esc(g.folder)}" title="${g.folder ? 'Show only this folder' : 'Files not in a folder'}">${esc(g.label || 'No folder')} <span>${g.items.length}</span></button>`).join('')}
      </div>` : '';
      return `<div class="files-bar">${sortsUp && groups[0].items.length > 1 ? sortMenu(p, groups[0]) : ''}${assets.length ? viewSwitch() : ''}</div>` + tabs + groups.map((g) => {
        const carded = g.folder || anyFolder;
        const shut = carded && collapsed.includes(g.folder);
        const name = esc(g.label || 'No folder');
        const link = g.folder && folderLinks[g.folder];
        const sortable = g.items.length > 1;
        const hasMenu = g.folder || sortable;
        return `<div class="file-group${carded ? ' fcard' : ''}${shut ? ' collapsed' : ''}${carded && !g.folder && !g.items.length ? ' loose-empty' : ''}" data-folder="${esc(g.folder)}">
      ${carded ? `<div class="folder-head">
        <button type="button" class="fold" aria-expanded="${shut ? 'false' : 'true'}" aria-label="${shut ? 'Open' : 'Close'} ${name}" title="Open or close this folder">${CHEVRON}</button>
        ${g.items.length ? `<input type="checkbox" class="pick-group" aria-label="Select every file in ${name}">` : ''}
        ${g.folder ? FOLDER_ICON : ''}<b class="fold-name">${name}</b> <span class="muted fold-count">${g.items.length}</span>
        ${g.folder ? `<form method="post" action="/projects/${p.id}/folders/rename" class="folder-rename" hidden>
          <input type="hidden" name="folder" value="${esc(g.folder)}">
          <input name="name" value="${esc(g.folder.split('/').pop())}" maxlength="100" required aria-label="New name for ${esc(g.label)}">
          <button class="btn small">Save</button><button class="link small" type="button" data-rename-cancel>Cancel</button>
        </form>` : ''}
        ${hasMenu ? `<button type="button" class="menu-btn" data-folder-menu aria-haspopup="true" aria-expanded="false" aria-label="Options for ${name}" title="Folder options">${UI_ICON.dots}</button>
        <div class="folder-menu" hidden>
          <div class="menu-head">${g.folder ? FOLDER_ICON : ''}<b>${name}</b><span class="muted">${g.items.length} file${g.items.length === 1 ? '' : 's'}</span>
            ${g.folder ? `<span class="folder-order">${['up', 'down'].map((d) => `<form method="post" action="/projects/${p.id}/folders/order"><input type="hidden" name="folder" value="${esc(g.folder)}"><input type="hidden" name="dir" value="${d}"><button class="order-btn" title="Move folder ${d}" aria-label="Move ${esc(g.label)} ${d}"${(d === 'up' ? g === firstFolder : g === lastGroup) ? ' disabled' : ''}>${UI_ICON[d]}</button></form>`).join('')}</span>` : ''}
          </div>
          ${g.folder ? `<button class="menu-item" type="button" data-rename>${UI_ICON.pen}<span>Rename</span></button>` : ''}
          ${g.folder && !link ? `<form method="post" action="/projects/${p.id}/folders/link"><input type="hidden" name="folder" value="${esc(g.folder)}"><button class="menu-item">${UI_ICON.link}<span>Share this folder<small>A link that opens only this folder</small></span></button></form>` : ''}
          ${sortable ? `<div class="menu-item menu-sort">${UI_ICON.sort}<span>Sort files</span>${sortMenu(p, g)}</div>` : ''}
          ${g.folder ? `<div class="menu-sep"></div>
          <form method="post" action="/projects/${p.id}/folders/remove"${confirmAttr(g.items.length
            ? `Remove the folder “${g.label}”? Its ${g.items.length} file${g.items.length === 1 ? '' : 's'} stay in the delivery and move up a level.`
            : `Remove the empty folder “${g.label}”?`)}><input type="hidden" name="folder" value="${esc(g.folder)}"><button class="menu-item danger">${UI_ICON.trash}<span>Remove folder<small>${g.items.length ? 'Its files stay in the delivery' : 'The folder is empty'}</small></span></button></form>` : ''}
        </div>` : ''}
      </div>
      ${sortable || link ? `<div class="folder-meta">${sortable ? `<button type="button" class="chip" data-folder-menu title="Change how these files are sorted">${UI_ICON.sort}${SORTS[g.sort]}</button>` : ''}${link ? '<span class="chip on"><i></i>Folder link on</span>' : ''}</div>` : ''}` : ''}
      ${link ? (() => { const id = `folder-link-${esc(link)}`; return `<div class="folder-link">
        <span class="small muted">Folder link · only shows this folder</span>
        <div class="copy"><input readonly id="${id}" value="${esc(`${origin}/d/${link}`)}"><button class="btn small" type="button" data-copy="#${id}">Copy</button></div>
        <a class="link small" href="/d/${esc(link)}" target="_blank">Preview</a>
        <form method="post" action="/projects/${p.id}/folders/link"${confirmAttr(`Turn off the link for “${g.label}”? Anyone who has it will no longer be able to open it.`)}><input type="hidden" name="folder" value="${esc(g.folder)}"><input type="hidden" name="on" value="0"><button class="link small danger">Turn off link</button></form>
      </div>`; })() : ''}
      ${g.items.length ? `<div class="asset-grid"${g.sort === 'custom' && g.items.length > 1 ? ' data-custom' : ''}>${g.items.map((a, i) => `
      <div class="asset" data-id="${a.id}" draggable="true">
        <label class="pick" title="Select"><input type="checkbox" name="ids" value="${a.id}" form="bulk" aria-label="Select ${esc(a.original_name)}"></label>
        <div class="thumb">${a.thumb_name ? `<img loading="lazy" draggable="false" src="/d/${p.share_token}/thumb/${a.id}" alt="">` : `<div class="file-icon">${esc((a.original_name.split('.').pop() || 'file').toUpperCase())}</div>`}
        ${a.kind === 'video' ? '<span class="badge">▶<span> Video</span></span>' : ''}${p.cover_asset_id === a.id ? '<span class="badge left">Cover</span>' : ''}</div>
        <div class="asset-meta"><span class="a-name" title="${esc(a.original_name)}">${esc(a.original_name).replace(/([_.-])/g, '$1<wbr>')}</span><span class="muted small a-sub"><span class="a-ext">${esc(extOf(a).toUpperCase() || KIND_LABEL[a.kind] || 'File')} · </span>${fmtSize(a.size)} · ${a.downloads} dl</span></div>
        <div class="a-cols"><span class="a-kind">${esc(KIND_LABEL[a.kind] || 'File')}${extOf(a) ? ` <span class="muted">${esc(extOf(a).toUpperCase())}</span>` : ''}</span><span class="a-size">${fmtSize(a.size)}</span><span class="a-dl">${a.downloads} download${a.downloads === 1 ? '' : 's'}</span><span class="a-date muted">${fmtDate(a.created_at)}</span></div>
        <div class="asset-actions">
          ${g.sort === 'custom' && g.items.length > 1 ? `<span class="nudge">${['up', 'down'].map((d) => `<form method="post" action="/projects/${p.id}/assets/${a.id}/nudge"><input type="hidden" name="dir" value="${d}"><button class="order-btn" title="Move ${d === 'up' ? 'earlier' : 'later'}" aria-label="Move ${esc(a.original_name)} ${d === 'up' ? 'earlier' : 'later'}"${(d === 'up' ? i === 0 : i === g.items.length - 1) ? ' disabled' : ''}><span class="h">${d === 'up' ? '←' : '→'}</span><span class="v">${d === 'up' ? '↑' : '↓'}</span></button></form>`).join('')}</span>` : ''}
          ${a.thumb_name || a.kind === 'video' ? `<form method="post" action="/projects/${p.id}/cover/${a.id}"><button class="link small">Set cover</button></form>` : ''}
          <form method="post" action="/projects/${p.id}/assets/${a.id}/delete" onsubmit="return confirm('Delete this file?')"><button class="link small danger">Delete</button></form>
        </div>
      </div>`).join('')}</div>` : `<div class="folder-empty">${g.folder ? 'Empty folder. Drag files here, or select files and choose Move.' : 'Drop here to take files out of their folder.'}</div>`}
    </div>`; }).join('');
    })()}
    <div class="menu-scrim" hidden></div>
    ${assets.length ? `<form method="post" action="/projects/${p.id}/assets/move" id="bulk" class="bulk-bar" hidden>
      <span class="bulk-count" data-count>0 selected</span>
      <label class="bulk-move">${UI_ICON.move}
        <select name="folder" aria-label="Move the selected files to">
          <option value="__pick" disabled selected hidden>Move to…</option>
          <option value="">No folder</option>
          ${[...new Set([...byFolder(assets, folders, folderOrder, sorts).map((g) => g.folder).filter(Boolean)])].map((f) => `<option value="${esc(f)}">${esc(f.split('/').join(' / '))}</option>`).join('')}
          <option value="__new">New folder…</option>
        </select>
      </label>
      <input name="new_folder" placeholder="Folder name" maxlength="100" hidden aria-label="New folder name">
      <button class="btn small" data-move-go hidden>Move</button>
      <button class="bulk-icon danger" formaction="/projects/${p.id}/assets/delete" data-delete title="Delete the selected files" aria-label="Delete the selected files">${UI_ICON.trash}</button>
      <button class="bulk-icon" type="button" data-clear title="Clear the selection" aria-label="Clear the selection">${UI_ICON.close}</button>
    </form>` : ''}
  </section>

  <section class="settings">
    <h2>Settings</h2>
    ${saved ? '<p class="ok">Saved.</p>' : ''}
    <form method="post" action="/projects/${p.id}/settings" class="stack">
      <div class="row"><label>Title<input name="title" required value="${esc(p.title)}"></label>
      <label>Type<select name="type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${p.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
      <div class="row"><label>Client name<input name="client_name" value="${esc(p.client_name)}"></label><label>Client email<input type="email" name="client_email" value="${esc(p.client_email)}"></label></div>
      <label>Message to client<textarea name="message" rows="3" placeholder="Thanks for working with us! Here are your finals.">${esc(p.message)}</textarea></label>
      <div class="row"><label>Password <span class="muted">${p.password_hash ? '(set, leave blank to keep)' : '(optional)'}</span><input type="password" name="password" autocomplete="new-password"></label>
      <label>Expires on <span class="muted">(optional)</span><input type="date" name="expires_at" value="${esc(p.expires_at || '')}"></label></div>
      <label class="check"><input type="checkbox" name="allow_download" ${p.allow_download ? 'checked' : ''}> Allow client downloads</label>
      ${autoDeleteField(p)}
      ${p.password_hash ? '<label class="check"><input type="checkbox" name="remove_password"> Remove password</label>' : ''}
      <div class="row form-end"><button class="btn">Save settings</button></div>
    </form>
    <div class="danger-zone">
      <form method="post" action="/projects/${p.id}/rotate" onsubmit="return confirm('The old link will stop working. Continue?')"><button class="btn ghost">Generate new link</button></form>
      <form method="post" action="/projects/${p.id}/delete" onsubmit="return confirm('Delete this delivery and all its files?')"><button class="btn ghost danger">Delete delivery</button></form>
    </div>
  </section>
</main>` });
}

const fmtUnix = (t) => t ? new Date(t * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const dollars = (cents) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
// Text for an inline onsubmit="return confirm('…')": quotes escaped for JS first, then the whole thing for HTML.
const confirmAttr = (text) => ` onsubmit="return confirm(${esc(JSON.stringify(text))})"`;

// Plans page: three plans, a monthly/yearly switch (pure CSS), the creator's usage, and the
// right button on each plan for where they are now (sign up, upgrade, switch, cancel, keep).
function pricingPage({ user, usage, plans, billingOn, subscribed, notice = {} }) {
  const cur = user ? (subscribed ? user.plan : 'free') : null;
  const curIv = subscribed ? user.plan_interval : null;
  const ending = subscribed && !!user.plan_cancel_at_end;
  const ends = user ? fmtUnix(user.plan_period_end) : '';
  const startIv = curIv === 'year' ? 'year' : 'month';
  const curName = plans[cur]?.name || 'Free';

  const disabled = (label) => `<button class="btn ghost block" disabled>${label}</button>`;
  const post = (action, label, { cls = 'btn block', fields = {}, confirm } = {}) =>
    `<form method="post" action="${action}"${confirm ? confirmAttr(confirm) : ''}>${Object.entries(fields)
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('')}<button class="${cls}">${label}</button></form>`;

  function action(p, iv) {
    if (!user) return p.id === 'free' ? '<a class="btn ghost block" href="/signup">Start free</a>' : `<a class="btn block" href="/signup">Start with ${p.name}</a>`;
    if (p.id === 'free') {
      if (cur === 'free') return disabled('Current plan');
      if (ending) return `<p class="plan-note">You move to Free on ${ends}.</p>`;
      return post('/billing/cancel', 'Switch to Free', { cls: 'btn ghost block', confirm: `Cancel your ${curName} plan? You keep its space until ${ends}, then move to Free.` });
    }
    if (!billingOn) return disabled('Available soon');
    if (p.id === cur && iv === curIv) return ending ? post('/billing/resume', `Keep ${p.name}`) : disabled('Current plan');
    if (usage && usage.used > p.limit) return `${disabled(`Switch to ${p.name}`)}<p class="plan-note">You're storing ${fmtSize(usage.used)}, more than ${p.name} holds.</p>`;
    const label = p.id === cur ? `Switch to ${iv === 'year' ? 'yearly' : 'monthly'}`
      : !subscribed || p.limit > plans[cur].limit ? `Upgrade to ${p.name}` : `Switch to ${p.name}`;
    // A live subscription changes on the spot (no Stripe page), so say what will happen first.
    const pays = p.limit > plans[cur].limit || (p.id === cur && iv === 'year');
    const confirm = subscribed ? `Switch to ${p.name} at ${dollars(p[iv])} a ${iv}? ${pays ? 'You pay the difference today with the card on file.' : 'The difference is credited to your next bill.'}` : null;
    return post('/billing/checkout', label, { fields: { plan: p.id, interval: iv }, confirm });
  }

  const card = (p) => `
    <article class="plan${p.id === cur ? ' current' : ''}${p.id === (picked ? picked.id : 'pro') ? ' featured' : ''}">
      <div class="plan-top"><h2>${p.name}</h2>${p.id === cur ? '<span class="tag">Your plan</span>' : ''}</div>
      <p class="muted small plan-line">${esc(p.line)}</p>
      <p class="plan-space"><b>${planSize(p.limit)}</b> of storage</p>
      <p class="muted small plan-brand">${p.id === 'free' ? 'Your brand/studio name on deliveries' : 'Your logo on deliveries'}</p>
      <p class="plan-price">${p.month ? `<span class="iv-month"><b>${dollars(p.month)}</b> / month</span><span class="iv-year"><b>${dollars(p.year)}</b> / year <small>${dollars(p.year / 12)} a month</small></span>` : '<b>$0</b> <small>forever</small>'}</p>
      <div class="plan-action"><div class="iv-month">${action(p, 'month')}</div><div class="iv-year">${action(p, 'year')}</div></div>
    </article>`;

  const messages = [];
  const picked = user && billingOn && !subscribed && ['pro', 'studio'].includes(notice.plan) ? plans[notice.plan] : null;
  if (picked) messages.push(`Choose monthly or yearly below to start ${picked.name}.`);
  if (user && notice.welcome) messages.push(subscribed ? `You're on ${curName} now. Your new space is ready.` : 'Thanks! Your payment is being confirmed. Refresh in a moment to see your new plan.');
  if (user && notice.changed && subscribed) messages.push(`Your plan is now ${curName}, billed ${curIv === 'year' ? 'yearly' : 'monthly'}.`);
  if (user && notice.canceled && ending) messages.push(`Your ${curName} plan ends on ${ends}. You keep its space until then.`);
  if (user && notice.resumed && subscribed && !ending) messages.push(`Your ${curName} plan will keep renewing.`);
  if (user && notice.toosmall && plans[notice.toosmall]) messages.push(`You're storing more than ${plans[notice.toosmall].name} holds. Delete some files first, then switch.`);
  const pastDue = subscribed && user.plan_status === 'past_due';

  return layout({
    title: 'Plans', user, current: '/pricing', bodyClass: user ? '' : 'pricing-public', header: user ? null : amNav({ base: '/', theme: 'light' }), body: `
<main class="wrap pricing" data-header-theme="light">
  <div class="pricing-head">
    <p class="eyebrow">Plans</p>
    <h1>Room for every delivery</h1>
    <p class="lede">Every plan includes unlimited deliveries and full-quality files. Pro and Studio add more space and your own logo on every delivery.</p>
  </div>
  ${messages.map((m) => `<p class="notice">${esc(m)}</p>`).join('')}
  ${pastDue ? `<p class="error">Your last payment didn't go through. Update your card under Manage billing to keep your ${esc(curName)} plan.</p>` : ''}
  ${usage ? storageMeter(usage) : ''}
  <div class="iv-toggle" role="radiogroup" aria-label="Billing period">
    <label><input type="radio" name="iv" id="iv-month" value="month"${startIv === 'month' ? ' checked' : ''}>Monthly</label>
    <label><input type="radio" name="iv" id="iv-year" value="year"${startIv === 'year' ? ' checked' : ''}>Yearly <span>2 months free</span></label>
  </div>
  <div class="plans">${Object.values(plans).map(card).join('')}</div>
  <p class="plans-all muted small">Every plan: unlimited deliveries · original quality · password and expiry on links · view and download stats · Download all</p>
  ${user && billingOn && user.stripe_customer_id ? `<div class="billing-manage"><span class="muted small">Update your card or download invoices</span>${post('/billing/portal', 'Manage billing', { cls: 'btn ghost small' })}</div>` : ''}
  ${user && !billingOn ? '<p class="muted small center">Paid plans open as soon as payments are connected.</p>' : ''}
  <section class="faq">
    <h2>Questions</h2>
    <details><summary>What counts toward my storage?</summary><p>The files you keep in your deliveries. Deleting a file or a whole delivery frees its space right away.</p></details>
    <details><summary>What happens if I go over?</summary><p>Nothing is deleted and your links keep working. New uploads pause until you upgrade or free up space.</p></details>
    <details><summary>Can I change or cancel anytime?</summary><p>Yes. Upgrades apply right away and you only pay the difference. If you cancel, you keep your plan until the end of the period you paid for, then move to Free.</p></details>
    <details><summary>Who handles payments?</summary><p>Stripe. Your card details go straight to Stripe and never touch ContentFlows.</p></details>
  </section>
</main>` });
}

function unlockPage({ project, studio, brand, error }) {
  return layout({ title: project.title, bodyClass: 'auth', body: `
<main class="auth-card">
  ${brand && brand.light ? `<p class="unlock-brand">${brandMark(brand, 'on-dark')}</p>` : `<p class="eyebrow">${esc(studio)}</p>`}
  <h1>${esc(project.title)}</h1>
  <p class="muted">This delivery is password protected.</p>
  ${error ? `<p class="error">${esc(error)}</p>` : ''}
  <form method="post" action="/d/${project.share_token}/unlock"><label>Password<input type="password" name="password" required autofocus></label>
  <button class="btn block">View delivery</button></form>
</main>` });
}

// Connect AI: API keys for the MCP server (/mcp), and how to add ContentFlows to an assistant.
// fresh: a key just made, shown this once with its connector address.
function connectPage({ user, keys, origin, fresh, error, vault, vaultError, vaultValues = {}, vaultNotice, google, googleError, googleNotice }) {
  const exampleUrl = fresh ? fresh.url : `${origin}/mcp/cf_your-key`;
  return layout({ title: 'Connect AI', user, current: '/connect', scripts: ['/static/upload.js'], body: `
<main class="wrap connect">
  <div class="page-head"><div><h1>Connect AI</h1>
  <p class="muted">Let Claude or another AI assistant create deliveries, add files from links and send you the share link, just by asking.</p></div></div>
  ${error ? `<p class="error">${esc(error)}</p>` : ''}
  ${fresh ? `<section class="share key-fresh">
    <div><h3>Your connector address for ${esc(fresh.name)}</h3><p class="muted small">Copy it now: it won't be shown again. Anyone with it can manage your deliveries, so keep it private.</p></div>
    <div class="copy"><input readonly value="${esc(fresh.url)}" id="mcp-url"><button class="btn" type="button" data-copy="#mcp-url">Copy</button></div>
    <div class="copy"><input readonly value="${esc(fresh.key)}" id="mcp-key" aria-label="API key on its own"><button class="btn ghost" type="button" data-copy="#mcp-key">Copy key</button></div>
  </section>` : ''}

  ${google ? `<section class="settings vault-connect" id="google">
    <h2>Google Drive</h2>
    <p class="muted">Let your AI assistant copy files from your Google Drive into a delivery. They don't need to be shared publicly: ContentFlows reads them with your permission and copies them at full quality, server to server. Access is read-only, and you can disconnect any time.</p>
    ${googleNotice ? `<p class="ok">${esc(googleNotice)}</p>` : ''}
    ${googleError ? `<p class="error">${esc(googleError)}</p>` : ''}
    ${google.connected ? `<div class="key-row"><div><b>Connected</b>${google.email ? ` <span class="muted small">${esc(google.email)}</span>` : ''}
        <p class="muted small">Try: "Add the videos in this Drive folder to the Ana López delivery."</p></div>
        <form method="post" action="/connect/google/remove"${confirmAttr('Disconnect Google Drive? Files already added to deliveries stay where they are.')}><button class="btn ghost danger">Disconnect</button></form>
      </div>` : `<form method="post" action="/connect/google" class="key-form"><button class="btn">Connect Google Drive</button></form>`}
  </section>` : ''}

  <section class="settings vault-connect" id="vault">
    <h2>Your Vault</h2>
    <p class="muted">Connect your storage Vault to pick files from it inside any delivery. Files are copied from the Vault at full quality, server to server, so big videos don't need to go through your computer.</p>
    ${vaultNotice ? `<p class="ok">${esc(vaultNotice)}</p>` : ''}
    ${vaultError ? `<p class="error">${esc(vaultError)}</p>` : ''}
    ${vault ? `<div class="key-row"><div><b>Connected</b> <span class="muted small mono">${esc(vault.address.replace(/^https?:\/\//, ''))}</span>
        ${vault.email ? `<p class="muted small">Vault account: ${esc(vault.email)}</p>` : ''}</div>
        <form method="post" action="/connect/vault/remove"${confirmAttr('Disconnect your Vault? Files already added to deliveries stay where they are.')}><button class="btn ghost danger">Disconnect</button></form>
      </div>` : `<ol class="muted small vault-steps">
        <li>In <a href="${VAULT_SITE}" target="_blank" rel="noopener">your Vault</a>, open <b>Security → Connected apps</b> and choose <b>Make a key</b>.</li>
        <li>Paste your Vault's address and the key below.</li>
      </ol>
      <form method="post" action="/connect/vault" class="key-form vault-form">
        <label>Vault address<input name="address" required placeholder="storage.yourstudio.com" value="${esc(vaultValues.address || '')}" autocomplete="off"></label>
        <label>Access key<input name="key" required placeholder="spk_…" autocomplete="off" spellcheck="false"></label>
        <button class="btn">Connect</button>
      </form>`}
  </section>

  <section class="settings">
    <h2>API keys</h2>
    <form method="post" action="/connect/keys" class="key-form">
      <label>Name <span class="muted">(where you'll use it)</span><input name="name" maxlength="80" placeholder="Claude"></label>
      <button class="btn">Make a key</button>
    </form>
    ${keys.length ? `<div class="key-list">${keys.map((k) => `
      <div class="key-row"><div><b>${esc(k.name)}</b> <span class="muted small mono">cf_…${esc(k.hint)}</span>
        <p class="muted small">Made ${fmtDate(k.created_at)} · ${k.last_used_at ? `last used ${fmtDate(k.last_used_at)}` : 'not used yet'}</p></div>
        <form method="post" action="/connect/keys/${k.id}/delete"${confirmAttr(`Revoke "${k.name}"? Assistants using it will lose access right away.`)}><button class="btn ghost danger">Revoke</button></form>
      </div>`).join('')}</div>` : '<p class="muted">No keys yet.</p>'}
  </section>

  <section class="connect-how">
    <h2>Add it to your assistant</h2>
    <div class="how-grid">
      <div class="how-card"><h3>Claude (web, desktop, phone)</h3>
        <ol><li>Open <b>Settings → Connectors</b> and choose <b>Add custom connector</b>.</li>
        <li>Name it ContentFlows and paste your connector address as the URL.</li>
        <li>In a chat, turn on ContentFlows and ask away.</li></ol></div>
      <div class="how-card"><h3>Claude Code</h3>
        <pre><code>claude mcp add --transport http contentflows ${esc(exampleUrl)}</code></pre></div>
      <div class="how-card"><h3>Other apps (Cursor, ChatGPT, …)</h3>
        <p class="muted small">Add a remote MCP server with the connector address. Apps that take headers can use <code>${esc(origin)}/mcp</code> with <code>Authorization: Bearer &lt;key&gt;</code> instead.</p></div>
    </div>
    <h3>Things to ask</h3>
    <ul class="muted">
      <li>"Create a photoshoot delivery for Ana López, add the photos from this Dropbox link, and give me the link."</li>
      <li>"Add the videos in my Drive folder &quot;Finals&quot; to Ana's delivery, in a folder called Reels." (connect Google Drive above first)</li>
      <li>"Upload the videos in my Desktop folder Finals to Ana's delivery." (in Claude Desktop with folder access, or Claude Code: Claude sends them from your computer straight to the delivery)</li>
      <li>"Put a password on the Nike commercial delivery and make it expire at the end of the month."</li>
      <li>"Which deliveries haven't been downloaded yet?"</li>
    </ul>
  </section>
</main>` });
}

// Profile: the creator's own account in one place. Their name and login email, the brand/studio
// name every plan shows clients, the logo that replaces it on Pro and up, and their password.
// section: which form an error belongs to, so it shows next to that form.
// One photo on the Profile page: a preview with Upload/Replace and Remove.
function photoSlot(user, kind, title, hint) {
  const file = kind === 'avatar' ? user.avatar : user.header_photo;
  return `<div class="look-slot look-${kind}">
    <div class="look-preview${file ? '' : ' empty'}">${file ? `<img src="/brand/${esc(file)}" alt="${esc(title)}">` : `<span>${kind === 'avatar' ? esc(initials(user.studio || user.name)) : 'No header yet'}</span>`}</div>
    <div class="logo-info"><h3>${title}</h3><p class="muted small">${hint}</p>
      <div class="row">
        <form method="post" action="/profile/photo" enctype="multipart/form-data" class="photo-form">
          <input type="hidden" name="kind" value="${kind}">
          <label class="btn ghost small file-btn">${file ? 'Replace' : 'Upload'}<input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required hidden></label>
        </form>
        ${file ? `<form method="post" action="/profile/photo/remove"><input type="hidden" name="kind" value="${kind}"><button class="btn ghost small danger">Remove</button></form>` : ''}
      </div>
    </div>
  </div>`;
}

function profilePage({ user, canBrand, mailOn, notice, error, section, values = {} }) {
  const name = user.studio || user.name;
  const err = (s) => (error && section === s ? `<p class="error">${esc(error)}</p>` : '');
  const slot = (kind, title, hint) => {
    const file = user[`logo_${kind}`];
    return `<div class="logo-slot logo-${kind}">
      <div class="logo-preview${file ? '' : ' empty'}">${file ? `<img src="/brand/${esc(file)}" alt="${esc(title)}">` : `<span>${esc(name)}</span>`}</div>
      <div class="logo-info"><h3>${title}</h3><p class="muted small">${hint}</p>
        ${canBrand ? `<div class="row">
          <form method="post" action="/profile/logo" enctype="multipart/form-data" class="logo-form">
            <input type="hidden" name="kind" value="${kind}">
            <label class="btn ghost small file-btn">${file ? 'Replace' : 'Upload'}<input type="file" name="logo" accept="image/png,image/svg+xml,image/jpeg,image/webp" required hidden></label>
          </form>
          ${file ? `<form method="post" action="/profile/logo/remove"><input type="hidden" name="kind" value="${kind}"><button class="btn ghost small danger">Remove</button></form>` : ''}
        </div>` : ''}
      </div>
    </div>`;
  };
  const kept = !canBrand && (user.logo_dark || user.logo_light);
  const v = { name: values.name ?? user.name, email: values.email ?? user.email };
  return layout({ title: 'Profile', user, current: '/profile', scripts: ['/static/profile.js'], body: `
<main class="wrap profile">
  <div class="page-head"><div><h1>Profile</h1>
  <p class="muted">Your account, your profile page, and how your studio appears to clients on every delivery.</p></div></div>
  ${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
  ${error && !['details', 'password', 'brand', 'look'].includes(section) ? `<p class="error">${esc(error)}</p>` : ''}

  <section class="settings" id="look">
    <h2>Profile page</h2>
    <p class="muted small">Your Deliveries page opens with these, like a profile. JPG, PNG or WebP up to 15 MB. A wide photo works best for the header.</p>
    ${err('look')}
    <div class="look-slots">
      ${photoSlot(user, 'avatar', 'Profile photo', 'Shown in a circle. Square photos crop best.')}
      ${photoSlot(user, 'header', 'Header photo', 'Shown across the top of your Deliveries page.')}
    </div>
    <form method="post" action="/profile/bio" class="grid2 look-bio">
      <label>Short bio <span class="muted">(up to 160 characters)</span><input name="bio" maxlength="160" value="${esc(user.bio || '')}" placeholder="Photo and film studio in Miami. Weddings, brands, music."></label>
      <div class="row form-end"><button class="btn">Save bio</button></div>
    </form>
  </section>

  <section class="settings" id="details">
    <h2>Your details</h2>
    ${err('details')}
    <form method="post" action="/profile/details" class="grid2 profile-details">
      <label>Your name<input name="name" maxlength="80" value="${esc(v.name)}" required autocomplete="name"></label>
      <label>Email <span class="muted">(you log in with it, and client replies come here)</span><input type="email" name="email" maxlength="254" value="${esc(v.email)}" required autocomplete="email" data-was="${esc(user.email)}"></label>
      <label class="email-pass"${v.email === user.email ? ' hidden' : ''}>Current password <span class="muted">(needed to change your email)</span><input type="password" name="current" autocomplete="current-password"></label>
      <div class="row form-end"><button class="btn">Save details</button></div>
    </form>
    ${mailOn && !user.email_verified ? `<form method="post" action="/profile/verify" class="row">
      <p class="muted small">Your email isn't confirmed yet. Confirm it to email delivery links to clients.</p>
      <button class="btn ghost small">Send confirmation link</button></form>` : ''}
  </section>

  <section class="settings" id="brand">
    <h2>Brand/Studio name</h2>
    ${err('brand')}
    <form method="post" action="/profile/studio" class="grid2">
      <label>Shown to clients<input name="studio" maxlength="80" value="${esc(user.studio || '')}" placeholder="${esc(user.name)}"></label>
      <div class="row form-end"><button class="btn">Save name</button></div>
    </form>
  </section>
  <section class="settings">
    <div class="brand-head"><h2>Logo</h2>${canBrand ? '' : '<span class="tag">Pro and Studio</span>'}</div>
    ${canBrand
      ? '<p class="muted small">Your logo replaces your brand/studio name at the top of every delivery. PNG or SVG with a transparent background works best, up to 2 MB. Upload one version, or both so it reads on light and dark backgrounds.</p>'
      : `<p class="muted">Put your own logo on every delivery with Pro or Studio. On Free, clients see your brand/studio name.</p>
         ${kept ? '<p class="muted small">Your logo is saved and comes back as soon as you upgrade.</p>' : ''}
         <p><a class="btn" href="/pricing">See plans</a></p>`}
    ${canBrand ? `<div class="logo-slots">
      ${slot('dark', 'For light backgrounds', 'A dark version, used on white and light sections.')}
      ${slot('light', 'For dark backgrounds', 'A light or white version, used over your cover and dark sections.')}
    </div>` : ''}
  </section>

  <section class="settings" id="password">
    <h2>Password</h2>
    ${err('password')}
    <form method="post" action="/profile/password" class="profile-pass">
      <label class="span2">Current password<input type="password" name="current" required autocomplete="current-password"></label>
      <label>New password <span class="muted">(8+ characters)</span><input type="password" name="password" minlength="8" required autocomplete="new-password"></label>
      <label>New password again<input type="password" name="confirm" minlength="8" required autocomplete="new-password"></label>
      <div class="row form-end"><button class="btn">Change password</button></div>
    </form>
  </section>
</main>` });
}

function messagePage(title, text) {
  return layout({ title, bodyClass: 'auth', body: `<main class="auth-card"><h1>${esc(title)}</h1><p class="muted">${esc(text)}</p></main>` });
}

const DL_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.5v8m0 0L4.75 7.25M8 10.5l3.25-3.25M3 13.5h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// Client delivery header: same bar as the home page (adapted from Antimetal), with the
// studio name as the logo, section links with the sliding dot, and Download all on the right.
// The creator's logo (Pro and up) in place of their name. The header flips between light ink over
// dark sections and dark ink over light ones, so each theme shows the matching version.
const brandMark = (brand, cls = '') => (brand && brand.dark
  ? `<span class="brand-mark ${cls}"><img class="bm-dark" src="${esc(brand.dark)}" alt="${esc(brand.name)}"><img class="bm-light" src="${esc(brand.light)}" alt="" aria-hidden="true"></span>`
  : '');

function deliveryHeader({ studio, brand, links, cta }) {
  const burger = `<svg class="am-i-open" width="16" height="12" viewBox="0 0 16 12" aria-hidden="true"><path d="M0 1h16M0 6h16M0 11h16" stroke="currentColor" stroke-width="1.4"/></svg><svg class="am-i-close" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M1 1l12 12M13 1L1 13" stroke="currentColor" stroke-width="1.4"/></svg>`;
  return `
<header class="am" id="am-header" data-theme="light">
  <div class="am-bar">
    ${brand && brand.dark ? `<a class="am-logo am-brand" href="#top">${brandMark(brand)}</a>` : `<a class="am-logo am-studio" href="#top">${esc(studio)}</a>`}
    <nav class="am-links" id="am-links" aria-label="Delivery">${links.map((l) => `<a class="am-link" href="${l.href}">${esc(l.label)}</a>`).join('')}<span class="am-dot" id="am-dot" aria-hidden="true"></span></nav>
    <div class="am-right">${cta ? `<a class="am-cta" href="${cta.href}">${cta.icon === false ? '' : DL_ICON}<span>${esc(cta.label)}</span></a>` : ''}
      <button class="am-burger" id="am-burger" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="am-mobile">${burger}</button></div>
  </div>
  <div class="am-mobile" id="am-mobile" aria-hidden="true">
    <nav class="am-m-links">${links.map((l) => `<a href="${l.href}">${esc(l.label)}</a>`).join('')}</nav>
    <div class="am-m-foot"><span class="am-m-login">${esc(studio)}</span>${cta ? `<a class="fs-cta" href="${cta.href}">${esc(cta.label)}</a>` : ''}</div>
  </div>
</header>`;
}

function deliveryPage({ project: p, assets, studio, brand, host = '', folderOrder = [], sorts = {} }) {
  const base = `/d/${p.share_token}`;
  const canDl = !!p.allow_download && assets.length > 0;
  // A video can be the cover even before it has a poster frame: the hero just plays it.
  const usable = (a) => a.thumb_name || a.kind === 'video';
  const cover = assets.find((a) => a.id === p.cover_asset_id && usable(a)) || assets.find((a) => a.thumb_name) || assets.find(usable);
  const isVisual = (a) => a.kind === 'image' || a.kind === 'video';
  const visualGroups = byFolder(assets.filter(isVisual), [], folderOrder, sorts);
  const otherGroups = byFolder(assets.filter((a) => !isVisual(a)), [], folderOrder, sorts);
  const visual = visualGroups.flatMap((g) => g.items);
  const folderZip = (g) => (canDl && g.folder ? `<a class="dl-folder-dl" href="${base}/zip?folder=${encodeURIComponent(g.folder)}">${DL_ICON}<span>Download folder</span></a>` : '');
  // Folders start closed so the client sees them all at once and opens the ones they want with the
  // arrow (or the folder's name). Their browser remembers which ones they opened.
  const folderHead = (g, tag) => (g.folder ? `<${tag} class="dl-folder"><button type="button" class="dl-fold" aria-expanded="false" aria-label="Open ${esc(g.label)}" title="Open or close this folder">${CHEVRON}</button>${FOLDER_ICON}<b class="dl-fold-name">${esc(g.label)}</b><em>${g.items.length}</em>${folderZip(g)}</${tag}>` : '');
  const photos = visual.filter((a) => a.kind === 'image').length;
  const films = visual.length - photos;
  const others = otherGroups.flatMap((g) => g.items);
  const total = assets.reduce((s, a) => s + a.size, 0);
  const type = TYPES[p.type] || 'Delivery';
  // What the client is told about how long the files stay: the expiry or deletion date, whichever comes
  // first, or (before any download) that the countdown starts with the first download.
  const until = retention.lastDay(p);
  const waiting = !!p.auto_delete && !p.delete_at && !!p.allow_download;
  const keepFor = retention.daysText(retention.daysOf(p));
  const availFact = until ? `Until ${fmtDate(until.at)}` : waiting ? `${keepFor} after download` : 'No expiry';
  const endNote = until && until.deleting
    ? `These files will be removed on ${fmtDate(until.at)}. Save what you need before then.`
    : until ? `Available until ${fmtDate(until.at)}. Save what you need before then.${waiting ? ` Files are removed ${keepFor} after your first download.` : ''}`
    : waiting ? `Files are removed ${keepFor} after your first download, so save everything you need.`
    : 'This link stays live until your creator turns it off.';
  const items = visual.map((a) => ({ id: a.id, kind: a.kind, name: a.original_name, mime: a.mime, size: a.size, src: `${base}/${a.kind === 'image' ? 'view' : 'media'}/${a.id}`, poster: a.thumb_name ? `${base}/thumb/${a.id}` : null, dl: p.allow_download ? `${base}/download/${a.id}` : null }));
  const ext = (n) => esc((n.split('.').pop() || 'file').slice(0, 4).toUpperCase());
  // Each tile's real shape (width / height of its thumbnail), so vertical photos and films show whole.
  // Extreme panoramas or slivers are kept within reason; the viewer still shows them in full.
  const tileShape = (a) => { const r = thumbRatio(a.thumb_name); return r ? ` data-ar="${Math.min(3, Math.max(0.4, r))}"` : ''; };
  const links = [...(visual.length ? [{ href: '#work', label: 'Gallery' }] : []), ...(others.length ? [{ href: '#files', label: 'Files' }] : [])];
  const message = p.message || `Your ${type.toLowerCase()} is ready. <span>Everything here is full quality, exactly as it left the studio.</span>`;
  const noteHtml = p.message ? esc(p.message).replace(/\n/g, '<br>') : message;
  const longNote = (p.message || '').length > 150;
  const filters = photos && films ? `<div class="dl-filter" role="group" aria-label="Show">
      <button type="button" class="on" data-f="all" aria-pressed="true">All <em>${visual.length}</em></button><button type="button" data-f="image" aria-pressed="false">Photos <em>${photos}</em></button><button type="button" data-f="video" aria-pressed="false">Films <em>${films}</em></button><span class="dl-filter-dot" aria-hidden="true"></span></div>` : '';
  return layout({ title: p.title, bodyClass: 'delivery', scripts: ['/static/gallery.js', '/static/photos.js'],
    header: deliveryHeader({ studio, brand, links, cta: canDl ? { href: `${base}/zip`, label: `Download all` } : null }), body: `
<section class="fs-hero dl-hero" id="top" data-header-theme="light">
  ${cover && cover.thumb_name ? `<div class="fs-backdrop" style="background-image:url('${base}/thumb/${cover.id}')" aria-hidden="true"></div>` : ''}
  ${cover ? (cover.kind === 'video'
    ? `<video class="fs-media" src="${base}/media/${cover.id}"${cover.thumb_name ? ` poster="${base}/thumb/${cover.id}"` : ''} autoplay muted loop playsinline preload="metadata"></video>`
    : `<img class="fs-media" src="${base}/view/${cover.id}" alt="">`) : ''}
  <h1 class="fs-title">${esc(p.title)}${p.client_name ? `<br><span>for ${esc(p.client_name)}.</span>` : ''}</h1>
  <div class="fs-aside">
    <p class="fs-mono">${esc(type)} · ${assets.length} file${assets.length === 1 ? '' : 's'} · ${fmtSize(total)}<br>Delivered by ${esc(studio)}</p>
    ${canDl ? `<a class="fs-cta" href="${base}/zip">Download all</a>` : `<a class="fs-cta" href="#work">View files</a>`}
  </div>
</section>

<section class="lp lp-light dl-intro" data-header-theme="dark">
  <div class="lp-inner">
    <p class="lp-label">(A note from ${esc(studio)})</p>
    <h2 class="lp-statement dl-note${longNote ? ' is-long' : ''}">${noteHtml}</h2>
    <dl class="dl-facts">
      <div><dt>Files</dt><dd>${assets.length}</dd></div>
      <div><dt>Total size</dt><dd>${fmtSize(total)}</dd></div>
      <div><dt>Quality</dt><dd>Original</dd></div>
      <div><dt>Available</dt><dd>${availFact}</dd></div>
    </dl>
  </div>
</section>

${!assets.length ? `<section class="lp lp-dark dl-empty" data-header-theme="light"><div class="lp-inner"><div class="dl-empty-sym">${SYMBOL('anim-loader')}</div><h2 class="lp-heading">Files are on the way.</h2><p class="lp-body">${esc(studio)} hasn't added anything yet. This page updates as soon as they do.</p></div></section>` : ''}

${visual.length ? `<section class="lp lp-light dl-gallery" id="work" data-header-theme="dark">
  <div class="lp-inner">
    <p class="lp-label">(01) Gallery</p>
    <div class="dl-board">
      <div class="dl-head">
        <button type="button" class="dl-link" aria-label="Copy the link to this delivery"><span class="dl-link-text">${esc(host + base)}</span><span class="dl-link-tip" aria-hidden="true">Copy</span></button>
        ${filters}
      </div>
      ${(() => { let i = 0; return visualGroups.map((g) => `<div class="dl-group${g.folder ? ' collapsed' : ''}" data-folder="${esc(g.folder)}">${folderHead(g, 'div')}<div class="dl-grid">${g.items.map((a) => `
        <figure class="dl-tile ${a.kind}" data-index="${i++}"${tileShape(a)} data-id="${a.id}" data-kind="${a.kind}" data-size="${a.size}" tabindex="0" aria-label="Open ${esc(a.original_name)}">
          ${a.thumb_name ? `<img loading="lazy" src="${base}/thumb/${a.id}" alt="">` : `<div class="dl-noimg">${ext(a.original_name)}</div>`}
          ${a.kind === 'video' ? '<span class="dl-play" aria-hidden="true"></span>' : ''}
          ${canDl ? `<button type="button" class="dl-check" aria-pressed="false" aria-label="Select ${esc(a.original_name)}"></button>` : ''}
          <figcaption><span>${esc(a.original_name)}</span>${canDl ? `<a class="dl-down" href="${base}/download/${a.id}" aria-label="Download ${esc(a.original_name)}">${DL_ICON}</a>` : ''}</figcaption>
        </figure>`).join('')}</div></div>`).join(''); })()}
    </div>
  </div>
</section>` : ''}

${others.length ? `<section class="lp lp-light dl-files" id="files" data-header-theme="dark">
  <div class="lp-inner">
    <p class="lp-label">(${visual.length ? '02' : '01'}) Files</p>
    ${otherGroups.map((g) => `<div class="dl-fgroup${g.folder ? ' collapsed' : ''}" data-folder="${esc(g.folder)}">${folderHead(g, 'div')}<ul class="dl-list">${g.items.map((a) => `
      <li class="dl-file">
        <span class="dl-ext">${ext(a.original_name)}</span>
        <div class="dl-meta"><b>${esc(a.original_name)}</b><small>${a.kind === 'audio' ? 'Audio' : 'File'} · ${fmtSize(a.size)}</small></div>
        ${a.kind === 'audio' ? `<div class="dl-player" data-src="${base}/media/${a.id}"><button type="button" class="dl-pp" aria-label="Play ${esc(a.original_name)}"><i></i></button><div class="dl-track"><i></i></div><span class="dl-time">0:00</span></div>` : '<span class="dl-spacer"></span>'}
        ${p.allow_download ? `<a class="dl-btn" href="${base}/download/${a.id}">${DL_ICON}<span>Download</span></a>` : ''}
      </li>`).join('')}</ul></div>`).join('')}
  </div>
</section>` : ''}

<footer class="end dl-end" data-header-theme="light">
  <div class="end-inner">
    <div class="dl-end-sym">${SYMBOL('anim-loader')}</div>
    <p class="lp-label">(That's everything)</p>
    <h2 class="end-title">${esc(p.title)}<br><span>delivered by ${esc(studio)}.</span></h2>
    ${canDl ? `<a class="fs-cta" href="${base}/zip">Download all · ${fmtSize(total)}</a>` : ''}
    <p class="end-sub">${endNote}</p>
  </div>
  <div class="end-foot"><span class="fs-mono">© ${esc(studio)}</span><a class="dl-made" href="/" aria-label="Made with ContentFlows">Made with <span class="foot-logo">${LOGO}</span></a></div>
</footer>

${canDl ? `<div class="dl-selbar" id="dl-selbar" aria-live="polite">
  <span class="dl-selcount" id="dl-selcount"></span>
  <button type="button" class="dl-selclear" id="dl-selclear">Clear</button>
  <a class="fs-cta" id="dl-seldl" href="${base}/zip" data-base="${base}/zip">Download selected</a>
</div>` : ''}

<div id="lightbox" hidden role="dialog" aria-modal="true" aria-label="Viewer" tabindex="-1">
  <div class="lb-top">
    <span class="lb-count"></span>
    <span class="lb-name"></span>
    <div class="lb-actions"><a class="fs-cta lb-dl" hidden>Download</a><button type="button" class="lb-close" aria-label="Close">Close</button></div>
  </div>
  <button type="button" class="lb-prev" aria-label="Previous"><svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M12.5 4.5 7 10l5.5 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  <div class="lb-stage"></div>
  <button type="button" class="lb-next" aria-label="Next"><svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M7.5 4.5 13 10l-5.5 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
</div>
<script>window.CF_ITEMS = ${JSON.stringify(items).replace(/</g, '\\u003c')};</script>` });
}

// ---------- portfolio ----------
const pfLink = (origin, handle) => `${origin}/p/${handle}`;
const pfThumb = (i) => (i && i.thumb_name ? `/portfolio/f/${i.id}/thumb` : null);
const pfMeta = (w) => [TYPES[w.type] || null, w.year, w.show_client && w.client_name ? `for ${w.client_name}` : null].filter(Boolean);
const copyScript = `<script>document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => {
  const i = document.querySelector(b.dataset.copy); i.select(); navigator.clipboard?.writeText(i.value).catch(() => document.execCommand('copy'));
  const t = b.textContent; b.textContent = 'Copied'; setTimeout(() => (b.textContent = t), 1400); }));</script>`;

// The creator's portfolio page in the app: its address and whether it's public, the deliveries in it,
// and the deliveries the portfolio suggests, each with a cover and files already picked.
function portfolioAdmin({ user, works, suggestions, origin, suggested, notice, error }) {
  const live = !!(user.portfolio_public && user.handle);
  const shown = works.filter((w) => w.visible && w.item_count).length;
  const status = live ? '<span class="pf-pill on">Public</span>' : '<span class="pf-pill">Private</span>';
  const move = (w, dir, label, off) => `<form method="post" action="/portfolio/works/${w.id}/move"><input type="hidden" name="dir" value="${dir}"><button class="icon-btn" ${off ? 'disabled' : ''} aria-label="Move ${esc(w.title)} ${dir}" title="${label}">${dir === 'up' ? '↑' : '↓'}</button></form>`;
  return layout({ title: 'Portfolio', user, current: '/portfolio', bodyClass: 'pf-app', body: `
<main class="wrap pf-admin">
  <div class="page-head"><div><h1>Portfolio</h1>
    <p class="muted">Your best work from your deliveries, on one page you can send to new clients.</p></div>
    ${user.handle ? `<a class="btn ghost" href="/p/${esc(user.handle)}" target="_blank" rel="noopener">${live ? 'Open portfolio' : 'Preview portfolio'}</a>` : ''}</div>
  ${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
  ${error ? `<p class="error">${esc(error)}</p>` : ''}

  <section class="pf-settings" id="settings">
    <div class="pf-settings-head"><div><h3>Your portfolio link ${status}</h3>
      <p class="muted small">${live ? `${shown} piece${shown === 1 ? '' : 's'} of work showing. Clients' names stay off unless you turn them on for a piece of work.` : 'Only you can see it until you publish it. Nothing from a delivery shows until you add that delivery below.'}</p></div></div>
    ${live ? `<div class="copy pf-copy"><input readonly value="${esc(pfLink(origin, user.handle))}" id="pf-link"><button class="btn" type="button" data-copy="#pf-link">Copy</button></div>` : ''}
    <form method="post" action="/portfolio/settings" class="pf-form">
      <label>Address<span class="pf-handle"><span class="muted">${esc(origin.replace(/^https?:\/\//, ''))}/p/</span><input name="handle" value="${esc(user.handle || suggested)}" pattern="[a-z0-9][a-z0-9\\-]{1,28}[a-z0-9]" maxlength="30" required autocapitalize="off" spellcheck="false" aria-label="Portfolio address"></span></label>
      <label>Get in touch <span class="muted">(email or link, optional)</span><input name="contact" value="${esc(user.portfolio_contact || '')}" placeholder="hello@yourstudio.com or https://instagram.com/yourstudio" maxlength="200"></label>
      <label class="check pf-public"><input type="checkbox" name="public" value="1"${user.portfolio_public ? ' checked' : ''}> <span><b>Public</b> <span class="muted">Anyone with the link can see your portfolio.</span></span></label>
      <div class="pf-form-end"><button class="btn">Save</button></div>
    </form>
  </section>

  <section id="works">
    <div class="ph-section-head"><h2>In your portfolio</h2>${works.length ? `<span class="muted small">${works.length} piece${works.length === 1 ? '' : 's'} of work · shown in this order</span>` : ''}</div>
    ${works.length ? `<ol class="pf-list">${works.map((w, k) => `
      <li class="pf-row${w.visible ? '' : ' is-hidden'}">
        <a class="pf-row-cover" href="/portfolio/works/${w.id}">${pfThumb(w.cover) ? `<img src="${pfThumb(w.cover)}" alt="" loading="lazy">` : '<span class="cover-empty"></span>'}</a>
        <div class="pf-row-txt"><a href="/portfolio/works/${w.id}"><b>${esc(w.title)}</b></a>
          <span class="muted small">${[...pfMeta(w), `${w.item_count} file${w.item_count === 1 ? '' : 's'}`].map(esc).join(' · ')}${w.project_id ? '' : ' · delivery deleted, files kept'}</span></div>
        <div class="pf-row-actions">
          ${w.visible ? '<span class="pf-pill on small">Showing</span>' : '<span class="pf-pill small">Hidden</span>'}
          <form method="post" action="/portfolio/works/${w.id}/visible">${w.visible ? '' : '<input type="hidden" name="visible" value="1">'}<button class="btn ghost small">${w.visible ? 'Hide' : 'Show'}</button></form>
          <a class="btn ghost small" href="/portfolio/works/${w.id}">Edit</a>
          ${move(w, 'up', 'Move up', k === 0)}${move(w, 'down', 'Move down', k === works.length - 1)}
        </div>
      </li>`).join('')}</ol>`
    : '<div class="pf-empty"><p class="muted">Nothing here yet. Add deliveries from the suggestions below and they show on your portfolio.</p></div>'}
  </section>

  <section id="suggested">
    <div class="ph-section-head"><h2>Ready to add</h2>${suggestions.length > 1 ? `<form method="post" action="/portfolio/add-all"><button class="btn small">Add all ${suggestions.length}</button></form>` : ''}</div>
    <p class="muted small pf-lede">Made from your deliveries: each one already has a cover and up to 12 photos and films picked. Nothing goes public until you add it, and you can change the files after.</p>
    ${suggestions.length ? `<div class="pf-suggest">${suggestions.map(({ project: p, picks }) => `
      <article class="pf-card">
        <div class="pf-strip pf-n${Math.min(4, picks.length)}">${picks.slice(0, 4).map((a) => (a.thumb_name ? `<img src="/d/${p.share_token}/thumb/${a.id}" alt="" loading="lazy">` : '<span class="cover-empty"></span>')).join('')}</div>
        <div class="pf-card-body">
          <span class="tag">${esc(TYPES[p.type] || p.type)}</span>
          <h3>${esc(p.title)}</h3>
          <p class="muted small">${picks.length} photo${picks.length === 1 ? '' : 's'} and film${picks.length === 1 ? '' : 's'} picked${p.client_name ? ` · client name hidden` : ''}</p>
          <div class="pf-card-actions">
            <form method="post" action="/portfolio/add/${p.id}"><button class="btn small">Add to portfolio</button></form>
            <form method="post" action="/portfolio/add/${p.id}"><input type="hidden" name="back" value="work"><button class="btn ghost small">Add and edit</button></form>
            <form method="post" action="/portfolio/dismiss/${p.id}"><button class="link small muted">Not this one</button></form>
          </div>
        </div>
      </article>`).join('')}</div>`
    : `<div class="pf-empty"><p class="muted">${works.length ? 'Every delivery with photos or films is already in your portfolio.' : 'Deliveries with photos or films show up here, ready to add.'}</p></div>`}
  </section>
</main>${copyScript}` });
}

// One piece of work: its words, whether it shows, and which of the delivery's files are in it.
function portfolioWork({ user, work: w, items, cover, project, available, max, notice }) {
  const tile = (i, k) => `<li class="pf-file">
      <div class="pf-file-img">${pfThumb(i) ? `<img src="${pfThumb(i)}" alt="" loading="lazy">` : `<span class="cover-empty"></span>`}${i.kind === 'video' ? '<span class="pf-kind">Film</span>' : ''}${cover && cover.id === i.id ? '<span class="pf-kind cover">Cover</span>' : ''}</div>
      <div class="pf-file-actions">
        ${cover && cover.id === i.id ? '' : `<form method="post" action="/portfolio/works/${w.id}/files/${i.id}/cover"><button class="link small">Make cover</button></form>`}
        <form method="post" action="/portfolio/works/${w.id}/files/${i.id}/move"><input type="hidden" name="dir" value="up"><button class="icon-btn" ${k === 0 ? 'disabled' : ''} aria-label="Move earlier" title="Move earlier">←</button></form>
        <form method="post" action="/portfolio/works/${w.id}/files/${i.id}/move"><input type="hidden" name="dir" value="down"><button class="icon-btn" ${k === items.length - 1 ? 'disabled' : ''} aria-label="Move later" title="Move later">→</button></form>
        <form method="post" action="/portfolio/works/${w.id}/files/${i.id}/remove"><button class="icon-btn danger" aria-label="Remove ${esc(i.original_name)} from the portfolio" title="Remove from portfolio">✕</button></form>
      </div>
    </li>`;
  return layout({ title: w.title, user, current: '/portfolio', bodyClass: 'pf-app', body: `
<main class="wrap pf-admin">
  <a class="back" href="/portfolio#works">← Portfolio</a>
  <div class="page-head"><div><span class="tag">${esc(TYPES[w.type] || 'Work')}</span><h1>${esc(w.title)}</h1>
    <p class="muted">${project ? `From the delivery <a class="link" href="/projects/${project.id}">${esc(project.title)}</a>` : 'Its delivery was deleted. These files are kept for your portfolio.'}</p></div>
    ${user.handle ? `<a class="btn ghost" href="/p/${esc(user.handle)}/w/${w.id}" target="_blank" rel="noopener">Preview</a>` : ''}</div>
  ${notice ? `<p class="notice">${esc(notice)}</p>` : ''}

  <section class="settings">
    <form method="post" action="/portfolio/works/${w.id}" class="pf-work-form">
      <label>Title<input name="title" value="${esc(w.title)}" maxlength="120" required></label>
      <label>Year<input name="year" value="${esc(w.year || '')}" inputmode="numeric" pattern="\\d{4}" maxlength="4" placeholder="2026"></label>
      <label class="span2">About this work <span class="muted">(optional)</span><textarea name="description" rows="3" maxlength="600" placeholder="The brief, the idea, the crew, what it was for.">${esc(w.description || '')}</textarea></label>
      <label>Client name<input name="client_name" value="${esc(w.client_name || '')}" maxlength="80"></label>
      <label class="check pf-showclient"><input type="checkbox" name="show_client" value="1"${w.show_client ? ' checked' : ''}> <span>Show the client's name <span class="muted">Only with their OK.</span></span></label>
      <label class="check span2"><input type="checkbox" name="visible" value="1"${w.visible ? ' checked' : ''}> <span><b>Show on my portfolio</b> <span class="muted">Off keeps it here, hidden from everyone else.</span></span></label>
      <div class="span2 pf-form-end"><button class="btn">Save</button></div>
    </form>
  </section>

  <section id="files">
    <div class="ph-section-head"><h2>Files <span class="muted">${items.length}</span></h2><span class="muted small">Shown in this order. The cover leads.</span></div>
    ${items.length ? `<ol class="pf-files">${items.map(tile).join('')}</ol>` : '<div class="pf-empty"><p class="muted">No files yet, so this work doesn\'t show. Add some from the delivery below.</p></div>'}
  </section>

  ${project ? `<section id="add">
    <div class="ph-section-head"><h2>Add from the delivery</h2><span class="muted small">${available.length ? `${available.length} more photo${available.length === 1 ? '' : 's'} and film${available.length === 1 ? '' : 's'}` : 'Every photo and film is already in'}</span></div>
    ${available.length ? `<form method="post" action="/portfolio/works/${w.id}/files" class="pf-add">
      <ul class="pf-files pick">${available.map((a) => `<li class="pf-file"><label class="pf-file-img">${a.thumb_name ? `<img src="/d/${project.share_token}/thumb/${a.id}" alt="" loading="lazy">` : '<span class="cover-empty"></span>'}${a.kind === 'video' ? '<span class="pf-kind">Film</span>' : ''}<input type="checkbox" name="ids" value="${a.id}" aria-label="Add ${esc(a.original_name)}"></label></li>`).join('')}</ul>
      <div class="pf-form-end"><span class="muted small">Up to ${max} files per piece of work.</span><button class="btn">Add selected</button></div>
    </form>` : ''}
  </section>` : ''}

  <section class="pf-danger">
    <form method="post" action="/portfolio/works/${w.id}/delete"${confirmAttr('Remove this work from your portfolio? The delivery itself is not touched.')}><button class="btn ghost small danger">Remove from portfolio</button></form>
    <p class="muted small">Files in your portfolio stay even if their delivery is deleted later, and count toward your storage until you remove them here.</p>
  </section>
</main>` });
}

// ---------- portfolio: public pages ----------
// Laid out like a client delivery: full-screen opening, the work as large covers, and a closing card.
const pfName = (o) => o.studio || o.name;
const contactHref = (c) => (c ? (/^https?:\/\//i.test(c) ? c : `mailto:${c}`) : null);
const previewBar = (o, text) => `<div class="pf-preview-bar"><span>${esc(text)}</span><a href="/portfolio">Edit portfolio</a></div>`;

function portfolioPage({ owner: o, brand, works, preview, isOwner }) {
  const name = pfName(o);
  const base = `/p/${o.handle}`;
  const lead = works.find((w) => w.cover);
  const hero = o.header_photo ? `/brand/${o.header_photo}` : lead && lead.cover.thumb_name ? `${base}/f/${lead.cover.id}/${lead.cover.kind === 'image' ? 'view' : 'thumb'}` : null;
  const contact = contactHref(o.portfolio_contact);
  const kinds = [...new Set(works.map((w) => TYPES[w.type]).filter(Boolean))].slice(0, 4);
  const coverSrc = (w) => (w.cover ? `${base}/f/${w.cover.id}/${w.cover.kind === 'image' ? 'view' : 'thumb'}` : null);
  return layout({ title: `${name} · Portfolio`, bodyClass: 'delivery portfolio',
    header: deliveryHeader({ studio: name, brand, links: [...(works.length ? [{ href: '#work', label: 'Work' }] : []), { href: '#about', label: 'About' }], cta: contact ? { href: contact, label: 'Get in touch', icon: false } : null })
      , body: `
${preview ? previewBar(o, 'Preview: your portfolio is private. Only you can see this page.') : isOwner ? previewBar(o, 'This is your public portfolio.') : ''}
<section class="fs-hero pf-hero" id="top" data-header-theme="light">
  ${hero ? `<img class="fs-media" src="${esc(hero)}" alt="">` : ''}
  <div class="pf-hero-id">
    ${o.avatar ? `<img class="pf-avatar" src="/brand/${esc(o.avatar)}" alt="">` : ''}
    <h1 class="fs-title">${esc(name)}${o.bio ? `<br><span>${esc(o.bio)}</span>` : ''}</h1>
  </div>
  <div class="fs-aside">
    <p class="fs-mono">${works.length} selected work${works.length === 1 ? '' : 's'}${kinds.length ? `<br>${kinds.map(esc).join(' · ')}` : ''}</p>
    ${works.length ? '<a class="fs-cta" href="#work">See the work</a>' : ''}
  </div>
</section>

<section class="lp lp-light pf-works" id="work" data-header-theme="dark">
  <div class="lp-inner">
    <p class="lp-label">(01) Selected work</p>
    ${works.length ? `<div class="pf-grid">${works.map((w, k) => `
      <a class="pf-work${k === 0 && works.length > 1 && works.length % 2 ? ' wide' : ''}" href="${base}/w/${w.id}">
        <div class="pf-work-img">${coverSrc(w) ? `<img src="${coverSrc(w)}" alt="" loading="${k < 2 ? 'eager' : 'lazy'}">` : ''}${w.cover && w.cover.kind === 'video' ? '<span class="dl-play" aria-hidden="true"></span>' : ''}</div>
        <div class="pf-work-txt"><h3>${esc(w.title)}</h3><span>${pfMeta(w).map(esc).join(' · ')}${pfMeta(w).length ? ' · ' : ''}${w.item_count} ${w.item_count === 1 ? 'piece' : 'pieces'}</span></div>
      </a>`).join('')}</div>` : `<p class="lp-body pf-none">${isOwner ? 'Nothing is showing yet. Add deliveries from your Portfolio page.' : 'New work is on the way.'}</p>`}
  </div>
</section>

<footer class="end dl-end" id="about" data-header-theme="light">
  <div class="end-inner">
    <div class="dl-end-sym">${SYMBOL('anim-loader')}</div>
    <p class="lp-label">(About)</p>
    <h2 class="end-title">${esc(name)}${o.bio ? `<br><span>${esc(o.bio)}</span>` : ''}</h2>
    ${contact ? `<a class="fs-cta" href="${esc(contact)}"${contact.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>Get in touch</a>` : ''}
    ${contact ? `<p class="end-sub">${esc(o.portfolio_contact.replace(/^https?:\/\//i, ''))}</p>` : ''}
  </div>
  <div class="end-foot"><span class="fs-mono">© ${esc(name)}</span><a class="dl-made" href="/" aria-label="Made with ContentFlows">Made with <span class="foot-logo">${LOGO}</span></a></div>
</footer>` });
}

function portfolioWorkPage({ owner: o, brand, work: w, items, cover, next, preview }) {
  const name = pfName(o);
  const base = `/p/${o.handle}`;
  const contact = contactHref(o.portfolio_contact);
  const meta = pfMeta(w);
  const visual = items.filter((i) => i.kind === 'image' || i.kind === 'video');
  const list = cover ? [cover, ...visual.filter((i) => i.id !== cover.id)] : visual;
  const src = (i) => `${base}/f/${i.id}/${i.kind === 'image' ? 'view' : 'media'}`;
  const data = list.map((i) => ({ id: i.id, kind: i.kind, name: w.title, mime: i.mime, size: i.size, src: src(i), poster: i.thumb_name ? `${base}/f/${i.id}/thumb` : null, dl: null }));
  const tileShape = (i) => { const r = thumbRatio(i.thumb_name); return r ? ` data-ar="${Math.min(3, Math.max(0.4, r))}"` : ''; };
  return layout({ title: `${w.title} · ${name}`, bodyClass: 'delivery portfolio', scripts: ['/static/gallery.js'],
    header: deliveryHeader({ studio: name, brand, links: [{ href: base, label: 'All work' }, { href: '#work', label: 'Gallery' }], cta: contact ? { href: contact, label: 'Get in touch', icon: false } : null })
      .replace(/href="#top"/, `href="${base}"`), body: `
${preview ? previewBar(o, 'Preview: only you can see this page right now.') : ''}
<section class="fs-hero dl-hero" id="top" data-header-theme="light">
  ${cover && cover.thumb_name ? `<div class="fs-backdrop" style="background-image:url('${base}/f/${cover.id}/thumb')" aria-hidden="true"></div>` : ''}
  ${cover ? (cover.kind === 'video'
    ? `<video class="fs-media" src="${base}/f/${cover.id}/media"${cover.thumb_name ? ` poster="${base}/f/${cover.id}/thumb"` : ''} autoplay muted loop playsinline preload="metadata"></video>`
    : `<img class="fs-media" src="${base}/f/${cover.id}/view" alt="">`) : ''}
  <h1 class="fs-title">${esc(w.title)}${meta.length ? `<br><span>${meta.map(esc).join(' · ')}</span>` : ''}</h1>
  <div class="fs-aside"><p class="fs-mono">${list.length} piece${list.length === 1 ? '' : 's'}<br>By ${esc(name)}</p><a class="fs-cta" href="#work">View gallery</a></div>
</section>

${w.description ? `<section class="lp lp-light dl-intro" data-header-theme="dark"><div class="lp-inner">
  <p class="lp-label">(About this work)</p>
  <h2 class="lp-statement dl-note${w.description.length > 150 ? ' is-long' : ''}">${esc(w.description).replace(/\n/g, '<br>')}</h2>
</div></section>` : ''}

<section class="lp lp-light dl-gallery" id="work" data-header-theme="dark">
  <div class="lp-inner">
    <p class="lp-label">(01) Gallery</p>
    <div class="dl-board"><div class="dl-group"><div class="dl-grid">${list.map((i, k) => `
      <figure class="dl-tile ${i.kind}" data-index="${k}"${tileShape(i)} data-id="${i.id}" data-kind="${i.kind}" data-size="${i.size}" tabindex="0" aria-label="Open ${i.kind === 'video' ? 'film' : 'photo'} ${k + 1}">
        ${i.thumb_name ? `<img loading="lazy" src="${base}/f/${i.id}/thumb" alt="">` : '<div class="dl-noimg"></div>'}
        ${i.kind === 'video' ? '<span class="dl-play" aria-hidden="true"></span>' : ''}
      </figure>`).join('')}</div></div></div>
  </div>
</section>

<footer class="end dl-end" data-header-theme="light">
  <div class="end-inner">
    ${next ? `<p class="lp-label">(Next work)</p>
    <a class="pf-next" href="${base}/w/${next.id}">${next.cover && next.cover.thumb_name ? `<img src="${base}/f/${next.cover.id}/thumb" alt="">` : ''}<h2 class="end-title">${esc(next.title)}<br><span>${pfMeta(next).map(esc).join(' · ') || 'See the work'}</span></h2></a>`
    : `<div class="dl-end-sym">${SYMBOL('anim-loader')}</div><h2 class="end-title">${esc(w.title)}<br><span>by ${esc(name)}.</span></h2>`}
    <div class="pf-end-actions"><a class="fs-cta" href="${base}">All work</a>${contact ? `<a class="fs-cta ghost" href="${esc(contact)}"${contact.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>Get in touch</a>` : ''}</div>
  </div>
  <div class="end-foot"><span class="fs-mono">© ${esc(name)}</span><a class="dl-made" href="/" aria-label="Made with ContentFlows">Made with <span class="foot-logo">${LOGO}</span></a></div>
</footer>

<div id="lightbox" hidden role="dialog" aria-modal="true" aria-label="Viewer" tabindex="-1">
  <div class="lb-top"><span class="lb-count"></span><span class="lb-name"></span><div class="lb-actions"><a class="fs-cta lb-dl" hidden>Download</a><button type="button" class="lb-close" aria-label="Close">Close</button></div></div>
  <button type="button" class="lb-prev" aria-label="Previous"><svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M12.5 4.5 7 10l5.5 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
  <div class="lb-stage"></div>
  <button type="button" class="lb-next" aria-label="Next"><svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M7.5 4.5 13 10l-5.5 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
</div>
<script>window.CF_ITEMS = ${JSON.stringify(data).replace(/</g, '\\u003c')};</script>` });
}

module.exports = { portfolioAdmin, portfolioWork, portfolioPage, portfolioWorkPage, profilePage, byFolder, SORTS, landing, authForm, dashboard, projectPage, connectPage, unlockPage, deliveryPage, messagePage, pricingPage, fmtSize, fmtDate, TYPES };
