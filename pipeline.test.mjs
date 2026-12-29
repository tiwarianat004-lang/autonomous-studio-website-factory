import assert from 'node:assert/strict'
import {decision,duplicate,drafts} from './src/pipeline.js'
const b={name:'Rose',city:'London',phone:'123456789',previewUrl:'https://example.org/demo'}
const r={businessMatch:'confirmed',confidence:81,verdict:'no_website_found',
  sources:[{url:'https://example.org/a'},{url:'https://example.net/b'}]}
assert.equal(decision(b,r),'')
for(const patch of [{incomplete:true},{possibleDomain:true},{verdict:'website_found'},
  {businessMatch:'weak'},{confidence:60},{sources:[r.sources[0],r.sources[0]]}])
  assert(decision(b,{...r,...patch}))
assert(decision({...b,websiteUrl:'https://example.com'},r))
assert(decision({...b,phone:''},r))
assert(duplicate(b,[{...b,suppressed:true}]))
assert.deepEqual(drafts({...b,suppressed:true}),{})
for(const message of [drafts(b).outreachDraft,drafts(b).dm]){
  assert(message.includes('US$300'))
  assert(message.includes(b.previewUrl))
}

import {readFileSync} from 'node:fs'
for (const file of ['index.html','app.js','gallery.js'])
  assert.equal(readFileSync(file,'utf8'),readFileSync('public/'+file,'utf8'))

import {siteSignal,knownPage} from './src/presence.js'
import {researchBusinessOnline} from './src/research.js'
const cafe={name:'Fresco Brunch',city:'London',country:'UK',address:'47 Marsham Street',phone:'+44 20 7222 5035'}
const branch={url:'https://www.frescolondon.co.uk/fresco-brunch-marsham-st',title:'Fresco Marsham Street',content:'55 Marsham St. 020 7222 5035'}
assert.equal(knownPage(cafe),branch.url)
assert.equal(siteSignal(cafe,branch),3)
assert.equal(siteSignal(cafe,{...branch,content:'London'}),2)
assert.equal(siteSignal(cafe,{url:'https://example.org',title:'Another café',content:'London'}),0)
// The independent screening path must override a false negative from the classifier.
process.env.TAVILY_API_KEY=process.env.GROQ_API_KEY='fixture'
const pages=['instagram.com','facebook.com','yelp.com'].map(h=>({url:'https://'+h+'/cafe',title:cafe.name,content:'London'}))
let fixture=branch
globalThis.fetch=async url=>url.includes('tavily.com') ?
  Response.json({results:[...pages,fixture]}) :
  Response.json({choices:[{message:{content:JSON.stringify({...r,sourceUrls:pages.map(p=>p.url)})}}]})
const hit=await researchBusinessOnline(cafe)
assert.equal(hit.officialWebsite,branch.url)
assert(decision(cafe,hit))
fixture={...branch,content:'Westminster'}
const hold=await researchBusinessOnline(cafe)
assert.equal(hold.verdict,'uncertain')
assert(decision(cafe,hold))

import {sourceGroup,corroborates,customDomain} from './src/presence.js'
const four={name:'Four Regions',city:'London',address:'252 Westminster Bridge Road, London',phone:'+44 20 7928 0988',email:'info@fourregions.co.uk'}
assert.equal(customDomain(four.email),'fourregions.co.uk')
assert.equal(customDomain('hello@gmail.com'),'')
assert(decision(four,r))
assert(decision(b,{...r,customMail:true}))
assert.equal(sourceGroup('https://m.example.co.uk/a'),'example.co.uk')
assert(decision(b,{...r,sources:[{url:'https://m.example.co.uk/a'},{url:'https://uk.example.co.uk/b'}]}))
assert.equal(corroborates(four,{title:'Four Regions Restaurant',content:'102-104 Kew Road Richmond 0208 940 9044'}),false)
assert(corroborates(four,{title:'Four Regions',content:'252 Westminster Bridge Road'}))

import {groqChat} from './src/groq.js'
const calls=[]
process.env.GEMINI_API_KEY='mock-gemini'
let status=429
globalThis.fetch=async(url,opts)=>{
  calls.push(url)
  if(url.includes('api.groq.com')){
    assert(!opts.headers['x-goog-api-key'])
    return Response.json(status===200?{choices:[{message:{content:'primary'}}]}:{},{status})
  }
  assert.equal(opts.headers['x-goog-api-key'],'mock-gemini')
  assert(!opts.headers.Authorization)
  assert.equal(JSON.parse(opts.body).generationConfig.responseMimeType,'application/json')
  return Response.json({candidates:[{content:{parts:[{text:'{"ok":true}'}]},finishReason:'STOP'}]})
}
assert.equal(await groqChat({prompt:'test'}),'{"ok":true}')
assert.equal(calls.length,2)
status=200
assert.equal(await groqChat({prompt:'test'}),'primary')
status=401
await assert.rejects(groqChat({prompt:'test'}),/rejected/)
delete process.env.GEMINI_API_KEY
status=429
await assert.rejects(groqChat({prompt:'test'}),/rate limit/)
assert.equal(calls.length,5)
