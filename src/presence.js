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

// A custom mail domain is a reason to pause. It is not proof of a working site.
export function customDomain(email){
  const host=String(email||'').trim().toLowerCase().split('@')[1]
  if(!host || /^(gmail|googlemail|outlook|hotmail|live|icloud|yahoo|aol|protonmail|proton|mail|ymail|msn|rediffmail)\.(com|net|in|co\.uk|me|co\.in|de|fr|ca|com\.au)$/.test(host)) return ''
  return host
}
export function sourceGroup(url){
  const host=new URL(url).hostname.toLowerCase().split('.')
  const parts=host.at(-1).length===2 && /^(com|co|org|net|gov|ac)$/.test(host.at(-2))?3:2
  const domain=host.slice(-parts).join('.')
  if(domain==='fb.com')return 'facebook.com'
  if(domain==='twitter.com')return 'x.com'
  return domain
}
export function corroborates(lead,page){
  const content=words([page.title,page.content,page.raw_content].filter(Boolean).join(' ')).join('')
  const name=words(lead.name).join('')
  if(!name || !content.includes(name))return false
  const phone=digits(lead.phone)
  const street=words(String(lead.address||'').split(',')[0]).join('')
  const city=words(lead.city).join('')
  return Boolean((phone.length>=8 && String(page.content||'').replace(/\D/g,'').includes(phone)) ||
    (street.length>=6 && content.includes(street)) || (city.length>=3 && content.includes(city)))
}
