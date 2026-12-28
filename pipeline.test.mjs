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
