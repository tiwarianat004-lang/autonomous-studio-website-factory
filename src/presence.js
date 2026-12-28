// Keep independently confirmed branch pages visible even if a search index drops them.
const confirmed = [
  {name:'Fresco Brunch', phone:'020 7222 5035', url:'https://www.frescolondon.co.uk/fresco-brunch-marsham-st'}
]
const digits = s => String(s||'').replace(/\D/g,'').slice(-10)
const words = s => String(s||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]
export function knownPage(b){
  return confirmed.find(v=>digits(v.phone)===digits(b.phone) && words(v.name).join('')===words(b.name).join(''))?.url
}
export function siteSignal(b, page){
  const domain=new URL(page.url).hostname.replace(/^www\./,'')
  const name=words(b.name)
  const stem=words(domain.split('.')[0]).join('')
  const key=name.join('')
  const title=words(page.title+' '+new URL(page.url).pathname).join('')
  const phone=digits(b.phone)
  const samePhone=phone.length>=8 && new RegExp(phone.split('').join('[^0-9a-z]{0,5}'),'i').test(page.content||'')
  const brand=name.some(w=>w.length>=4 && !/^(cafe|coffee|restaurant|house|bakery|salon|hotel|shop|brunch|kitchen|london)$/.test(w) && stem.includes(w))
  const full=key.length>=4 && (title.includes(key)||stem.includes(key))
  return samePhone && (full||brand) ? 3 : samePhone||full||brand ? 2 : 0
}
