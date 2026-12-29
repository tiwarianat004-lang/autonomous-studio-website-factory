import {customDomain,sourceGroup} from './presence.js'
export function decision(b, r) {
  if (b.websiteUrl || r.officialWebsite || r.verdict === 'website_found') return 'Website listed or found'
  if(customDomain(b.email)||customDomain(r.email)||r.customMail) return 'Business email domain needs review'
  if (r.verdict !== 'no_website_found' || r.businessMatch !== 'confirmed' ||
      !(r.confidence >= 75) || r.incomplete || r.possibleDomain) return 'Check identity or possible website'
  const hosts = new Set(r.sources.map(s => sourceGroup(s.url)))
  if (hosts.size < 2) return 'Needs more independent sources'
  if (!(b.phone || b.email || b.socialLinks?.length)) return 'No contact found'
  return ''
}

export function duplicate(b, list) {
  const key = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
  return list.some(p => (b.tomtomId && b.tomtomId === p.tomtomId) ||
    (key(b.name) === key(p.name) && key(b.city) === key(p.city)) ||
    (b.phone && key(b.phone).length >= 7 && key(b.phone) === key(p.phone)) ||
    (b.email && key(b.email) === key(p.email)) ||
    b.socialLinks?.some(u => p.socialLinks?.includes(u)))
}

export function drafts(p) {
  if (p.suppressed || ['opt_out','rejected'].includes(p.contactStatus)) return {}
  const price = p.quoteAmount ? (p.quoteCurrency+' '+p.quoteAmount) : 'US$300'
  const focus = /cafe|bakery|restaurant/i.test(p.category) ? 'browse the menu' : 'explore what you offer'
  const action = p.phone ? 'call in one tap' : 'get directions'
  const link = p.previewUrl || ''
  return {
    outreachDraft: `Hi ${p.name} team,

I came across ${p.name} in ${p.city} and built a mobile website preview so customers can ${focus} and ${action}.

${link}

I can finish this one-page site with your approved photos and details for ${price}. Domain and hosting are separate. Would you like to see any changes?

Anant Tiwari`,
    dm: `Hi ${p.name}! I put together a mobile preview for your business in ${p.city}. Customers can ${focus} and ${action}. ${link} I can finish it for ${price} plus domain and hosting. What do you think? — Anant`,
    outreachDraftAt:new Date().toISOString()
  }
}
