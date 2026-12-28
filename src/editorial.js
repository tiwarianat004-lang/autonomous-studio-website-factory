export function editorial(b,p,e) {
  const s=b.site, name=e(b.name), city=e(b.city)
  const menu=/cafe|restaurant|bakery/i.test(b.category)?'Menu':'Services'
  const map='https://www.google.com/maps/search/?api=1&query='+encodeURIComponent([b.name,b.address,b.city,b.country].filter(Boolean).join(', '))
  const phone=String(b.phone||'').replace(/[^+0-9]/g,'')
  const photos=s.imageAssets.filter(x=>/^https:\/\//.test(x.url))
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow"><title>${name} · ${city}</title>
  <style>
  *{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:${p.bg};color:${p.ink};font:16px/1.6 system-ui;overflow-wrap:anywhere}
  a{color:inherit;text-decoration:none}header,footer,nav,.controls{display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap}
  header,footer,section{padding:24px 6vw}header b{font:600 24px Georgia}small{font:600 11px system-ui;letter-spacing:.18em;text-transform:uppercase}
  .pill,button{display:inline-block;border-radius:40px;background:${p.dark};color:white;padding:14px 23px;font:600 14px system-ui;cursor:pointer;border:0;transition:.25s}
  .pill:hover,button:hover{transform:translateY(-3px);box-shadow:0 7px 24px #0003}nav a:hover,footer a:hover{text-decoration:underline}
  main,section{display:grid;grid-template-columns:1fr 1fr;align-items:center}main{margin:0 3vw;background:${p.dark};color:${p.paper};border-radius:28px;overflow:hidden}
  article{padding:5vw}h1,h2,summary{font:normal clamp(46px,6.1vw,112px)/1.02 Georgia;letter-spacing:-.045em;margin:26px 0;text-wrap:balance}
  h2{font-size:clamp(38px,5vw,88px)}p{max-width:44ch;margin:20px 0 32px}main .pill,button{background:${p.paper};color:${p.dark}}
  figure{margin:0;position:relative;height:clamp(500px,72vh,880px);min-width:0;background:repeating-radial-gradient(circle at 70% 36%,${p.accent} 0 2px,transparent 3px 21px),linear-gradient(145deg,${p.dark},${p.accent});display:grid;place-items:center}
  figure b{font:italic 16vw Georgia}img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
  .controls{position:absolute;bottom:20px;right:20px;background:#121212c9;padding:8px;border-radius:40px;font-size:13px}button{padding:12px 16px}
  section{padding-block:8vw;gap:6vw;align-items:start}summary{font-size:clamp(24px,2.2vw,42px);cursor:pointer;letter-spacing:-.025em}
  details{border-bottom:1px solid ${p.line}}details p{color:${p.muted}}#visit{background:${p.paper};align-items:center}
  .float{position:fixed;bottom:20px;right:20px;box-shadow:0 8px 28px #0003}footer{padding-bottom:96px;font-size:14px}
  @media(max-width:760px){main,section{grid-template-columns:100%}header{padding:20px 6vw}article{padding:38px 7vw}figure{height:390px}section{padding-block:48px}figure b{font-size:32vw}}
  @media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition:none!important}}
  </style></head><body><header><b>${name}</b><nav><a href="#list">${menu}</a><a href="#visit">Visit ↗</a></nav></header>
  <main><article><small>${city} · ${e(b.category)}</small><h1>${e(s.headline||b.name)}</h1><p>${e(s.subheadline)}</p><a class="pill" href="#list">Explore our ${menu.toLowerCase()} ↓</a></article>
  <figure><b aria-hidden="true">${e(b.name.slice(0,2))}</b>${photos.map((x,i)=>`<img ${i?'hidden':''} src="${e(x.url)}" alt="${e(x.alt)}" referrerpolicy="no-referrer">`).join('')}
  <div class="controls" style="${photos.length<2?'display:none':''}"><button aria-label="Previous photo">←</button><span aria-live="polite">1 / ${photos.length}</span><button aria-label="Next photo">→</button></div></figure></main>
  <section id="list"><div><small>01 / ${menu} concept</small><h2>${e(s.tagline||menu)}</h2><p>${e(s.about)}</p></div>
  <div>${s.services.map((v,i)=>`<details ${i?'':'open'}><summary>${e(v.title)} ${e(v.price||'')}</summary><p>${e(v.description)}</p></details>`).join('')}</div></section>
  <section id="visit"><div><small>02 / Find us</small><h2>${name}</h2>${e(b.address||b.city)}</div><div><a class="pill" href="${map}" target="_blank" rel="noreferrer">Get directions ↗</a><p>${phone?`<a href="tel:${phone}">${e(b.phone)}</a><br>`:''}${b.email?`<a href="mailto:${e(b.email)}">${e(b.email)}</a>`:''}</p>
  <nav>${(b.socialLinks||[]).filter(u=>/^https?:\/\//.test(u)).map(u=>`<a target="_blank" rel="noreferrer" href="${e(u)}">${e(new URL(u).hostname.replace(/^www\./,''))} ↗</a>`).join('')}</nav></div></section>
  <footer>Independent design preview · Photos and details subject to approval<a href="#">Back to top ↑</a></footer>
  <a class="pill float" href="${phone?'tel:'+phone:'#visit'}">${phone?'Call us ↗':'Visit us ↗'}</a><script src="/gallery.js"></script></body></html>`
}
