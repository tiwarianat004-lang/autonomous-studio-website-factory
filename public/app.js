const $ = (id) => document.getElementById(id);
let appState = { prospects: [], payments: [], stats: {} };
let selectedId = null;
let searchResults = [];
let discoveryQuery, checking=false;
let toastTimer = null;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function money(amount, currency) {
  const value = Number(amount || 0);
  return new Intl.NumberFormat(undefined, { style:'currency', currency:currency || 'INR', maximumFractionDigits: currency === 'INR' ? 0 : 2 }).format(value);
}
function showToast(message, isError = false) {
  const el = $('toast'); el.textContent = message; el.className = 'toast' + (isError ? ' error' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}
async function api(path, method = 'GET', payload = null) {
  const options = { method, credentials:'same-origin', headers:{} };
  if (payload) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(payload); }
  const response = await fetch('/api/' + path, options);
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok) throw new Error(data.error || 'Request failed (' + response.status + ').');
  return data;
}
function setBusy(button, busy, label) {
  if (!button) return;
  button.disabled = busy;
  if (busy) { button.dataset.original = button.textContent; button.innerHTML = '<span class="spinner"></span> ' + label; }
  else if (button.dataset.original) button.textContent = button.dataset.original;
}

async function checkSession() {
  try {
    const data = await api('me');
    if (data.authenticated) { $('loginView').classList.add('hidden'); $('appView').classList.remove('hidden'); await refresh(); }
    else { $('loginView').classList.remove('hidden'); $('appView').classList.add('hidden'); }
  } catch { $('loginView').classList.remove('hidden'); $('appView').classList.add('hidden'); }
}

async function refresh() {
  const data = await api('data');
  appState = data;
  if (selectedId && !appState.prospects.some(p => p.id === selectedId)) selectedId = null;
  render();
}

function render() {
  const leads = appState.prospects || [];
  $('statProspects').textContent = leads.length;
  $('statGenerated').textContent = leads.filter(p => p.generatedAt).length;
  $('statQuotes').textContent = leads.filter(p => Number(p.quoteAmount) > 0).length;
  $('statRevenue').textContent = money(appState.stats?.receivedINR || 0, 'INR');
  $('revenueTotal').textContent = money(appState.stats?.receivedINR || 0, 'INR');
  $('prospectCount').textContent = leads.length;
  renderProspects();
  renderSelected();
  renderPayments();
}

function renderProspects() {
  const host = $('prospectList');
  if (!appState.prospects.length) { host.className = 'prospect-list empty-state'; host.textContent = 'No prospects yet. Search for businesses above or add one manually.'; return; }
  host.className = 'prospect-list';
  host.innerHTML = appState.prospects.map(p => '<div class="prospect-item ' + (p.id === selectedId ? 'selected' : '') + '" data-select="' + esc(p.id) + '"><div class="row"><b>' + esc(p.name) + '</b><span class="stage-chip">' + esc((p.stage || 'prospect').replaceAll('_',' ')) + '</span></div><small>' + esc([p.category,p.city,p.country].filter(Boolean).join(' · ')) + '</small><small>' + esc(p.websiteStatus || 'not verified') + ' · ' + (p.generatedAt ? 'AI demo ready' : 'no demo yet') + '</small></div>').join('');
}

function selectedLead() { return appState.prospects.find(p => p.id === selectedId); }
function renderSelected() {
  const p = selectedLead();
  if (!p) { $('selectedName').textContent = 'Select a prospect'; $('selectedStage').textContent = 'No selection'; $('selectedDetails').className = 'empty-state'; $('selectedDetails').textContent = 'Select a business from your pipeline to verify its website, generate a demo and manage the sale.'; return; }
  $('selectedName').textContent = p.name;
  $('selectedStage').textContent = (p.stage || 'prospect').replaceAll('_',' ');
  const preview = p.generatedAt ? '<a class="preview-link" href="' + esc(p.previewUrl || '#') + '" target="_blank" rel="noreferrer">Open AI website preview ↗</a>' : '<p class="price-hint">No generated demo yet. Verify website status before generating.</p>';
  const photos = p.site?.imageAssets || [];
  const photoReview = p.site?.editorial ? '<p>Review photo sources and confirm permission before sharing. '+(photos.length ? photos.map((x,i)=>'<a target="_blank" rel="noreferrer" href="'+esc(x.sourceUrl||x.url)+'">Source '+(i+1)+'</a>').join(' · ') : 'No photos found. Add approved image URLs below.')+'</p><textarea id="photoUrls" placeholder="One HTTPS image URL per line">'+esc(photos.map(x=>x.url).join('\n'))+'</textarea><button class="button ghost small" data-action="photos">Update gallery</button>' : '';
  const draft = p.canPitch && !p.suppressed && p.outreachDraft && (!p.previewExpiresAt || Date.parse(p.previewExpiresAt)>Date.now()) ? '<div class="contact-draft">' + esc(p.outreachDraft) + '</div><button class="button ghost small" data-action="copy-draft">Copy email</button>' + (p.dm?'<div class="contact-draft">'+esc(p.dm)+'</div><button class="button ghost small" data-action="copy-dm">Copy DM</button>':'') : '';
  const contactStatus = p.contactStatus || 'not_contacted';
  const contactLinks = [];
  if (p.phone) contactLinks.push('<a href="tel:' + esc(p.phone) + '">Call ' + esc(p.phone) + '</a>');
  if (p.email) contactLinks.push('<a href="mailto:' + esc(p.email) + '">' + esc(p.email) + '</a>');
  (Array.isArray(p.socialLinks) ? p.socialLinks : []).forEach(url => contactLinks.push('<a href="' + esc(url) + '" target="_blank" rel="noreferrer">Social profile ↗</a>'));
  const businessContacts = contactLinks.length ? contactLinks.join(' · ') : 'No public contact detail was returned by the search provider. Research a public business contact before outreach.';
  const contactEditor = '<div class="field"><label>Public business email</label><input id="contactEmail" type="email" value="' + esc(p.email || '') + '" placeholder="hello@business.com"></div>' +
    '<div class="field"><label>Public business phone</label><input id="contactPhone" value="' + esc(p.phone || '') + '" placeholder="+44…"></div>' +
    '<div class="field"><label>Public social profile URLs (comma-separated)</label><input id="contactSocialLinks" value="' + esc((p.socialLinks || []).join(', ')) + '" placeholder="https://instagram.com/business"></div>' +
    '<button class="button ghost small" data-action="save-contacts">Save contact details</button>';
  const research = p.websiteResearch || null;
  const researchVerdict = research?.verdict === 'website_found' ? 'Likely official website found'
    : research?.verdict === 'no_website_found' ? 'No official website found in online research'
    : research?.verdict === 'uncertain' ? 'Research inconclusive' : 'Not researched yet';
  const researchSources = (Array.isArray(research?.sources) ? research.sources : []).slice(0, 6).map(source =>
    '<a href="' + esc(source.url) + '" target="_blank" rel="noreferrer">' + esc(source.title || source.url) + ' ↗</a>'
  ).join('<span class="research-separator"> · </span>');
  const researchPanel = research
    ? '<div class="research-report"><div class="research-report-top"><b>' + esc(researchVerdict) + '</b><span>' + (p.canPitch?'Check passed':'On hold') + '</span></div>' +
      '<p>' + esc(research.summary || research.reason || 'No summary supplied.') + '</p>' +
      '<small>Checked ' + esc(research.researchAt ? new Date(research.researchAt).toLocaleString() : 'recently') +
      ' · ' + Number(research.searchResultCount || 0) + ' web results · ' + Number(research.extractPagesReviewed || 0) + ' pages inspected</small>' +
      (research.officialWebsite ? '<p><b>Website candidate:</b> <a href="' + esc(research.officialWebsite) + '" target="_blank" rel="noreferrer">' + esc(research.officialWebsite) + ' ↗</a></p>' : '') +
      (researchSources ? '<div class="research-sources"><b>Evidence sources</b><div>' + researchSources + '</div></div>' : '') +
      ((research.limitations || []).length ? '<details class="research-limitations"><summary>Limitations and checks</summary><ul>' + research.limitations.slice(0, 5).map(item => '<li>' + esc(item) + '</li>').join('') + '</ul></details>' : '') +
      (p.canPitch && research.verdict === 'no_website_found' ? '<button class="button primary small" data-action="confirm-no-website">Confirm no website after review</button>' : '') +
      '</div>'
    : '<div class="research-report research-empty"><b>AI online research not run yet</b><p>Search the web for this exact business, inspect likely website pages, check public listings and social profiles, and collect publicly listed business contact details.</p></div>';

  $('selectedDetails').className = '';
  $('selectedDetails').innerHTML = '<div class="detail-layout">' +
    '<div class="detail-section"><h3>01 · Business information</h3><div class="price-hint">' + esc([p.category,p.city,p.country].filter(Boolean).join(' · ')) + '</div><div class="lead-contact">' + businessContacts + '</div>' + contactEditor + '<div class="research-action"><button class="button primary small" data-action="research">✦ Run AI website & contact research</button><div class="price-hint">Uses web search + AI analysis. Final website status remains under your review.</div></div>' + researchPanel + '<div class="field"><label>Website URL (if one exists)</label><input id="verifyWebsiteUrl" value="' + esc(p.websiteUrl || '') + '" placeholder="https://business.com"></div><div class="field"><label>Verification evidence / note</label><textarea id="verifyEvidence" placeholder="Where did you check, and when? A missing website URL in TomTom is not proof that no website exists.">' + esc(p.websiteEvidence || '') + '</textarea></div><div class="field"><label>Website status</label><select id="verifyStatus"><option value="needs_manual_check">Needs manual verification</option><option value="no_website_verified" ' + (p.websiteStatus === 'no_website_verified' ? 'selected' : '') + '>I verified: no website found</option><option value="website_found" ' + (p.websiteStatus === 'website_found' ? 'selected' : '') + '>Website exists</option></select></div><button class="button ghost small" data-action="verify-website">Save website check</button><div class="price-hint">Current status: ' + esc(p.websiteStatus || 'not verified') + '</div><hr><h3>02 · AI website concept</h3><div class="price-hint">AI uses only the business facts in this record. Review all generated copy before sharing.</div><button class="button primary" data-action="generate" ' + (p.canPitch?'':'disabled') + '>✦ Generate full website</button>' + (p.canPitch?'':'<p>Requires a successful web check within 24 hours. Businesses with an existing or possible site are excluded.</p>') + '' + preview + photoReview + '</div>' +
    '<div class="detail-section"><h3>03 · Outreach and client response</h3><div class="price-hint">Contact status: ' + esc(contactStatus.replaceAll('_',' ')) + (p.suppressed ? ' · SUPPRESSED' : '') + '</div><div class="field"><label>Contact method / basis reviewed</label><input id="contactBasisNote" value="' + esc(p.contactBasisNote || '') + '" placeholder="e.g. public business enquiry email, relevant B2B contact"></div><button class="button ghost small" data-action="contact-basis">Confirm contact review</button><div class="detail-actions"><button class="button ghost small" data-action="draft" ' + (p.suppressed || !p.canPitch ? 'disabled' : '') + '>Create outreach draft</button><button class="button ghost small" data-action="interested">Mark interested</button><button class="button ghost small" data-action="no-response">Record no response</button><button class="button danger small" data-action="reject">Declined / opt out</button></div><p class="price-hint">No-response follow-ups used: ' + Number(p.followUps || 0) + '/2. A rejection/opt-out blocks further drafts.</p>' + draft + '<hr><h3>04 · Quote and project</h3><div class="price-hint">Default base: ' + money(p.basePrice, p.currency) + ' · Domain and hosting extra. You approve negotiated prices.</div><div class="field"><label>Quote amount (' + esc(p.currency) + ')</label><input id="quoteAmount" type="number" min="1" step="1" value="' + esc(p.quoteAmount || p.basePrice) + '"></div><button class="button ghost small" data-action="quote">Save quote</button> ' + (p.quoteAmount ? '<button class="button ghost small" data-action="won">Mark accepted / won</button>' : '') + '<div class="field" style="margin-top:12px"><label>Payment received (' + esc(p.quoteCurrency || p.currency) + ')</label><input id="paymentAmount" type="number" min="0.01" step="0.01" placeholder="Amount actually received"></div><div class="field"><label>Conversion to INR (1 ' + esc(p.quoteCurrency || p.currency) + ' = ? INR)</label><input id="inrRate" type="number" min="0.0001" step="0.0001" value="' + (p.quoteCurrency === 'INR' || p.currency === 'INR' ? '1' : '') + '" placeholder="Enter current rate"></div><button class="button primary small" data-action="payment">Record received payment</button> <button class="button ghost small" data-action="delivered">Mark delivered</button></div>' +
    '</div><div class="source-note">Source: ' + esc(p.source || 'Manual') + (p.sourceLicense === 'ODbL' ? ' · © OpenStreetMap contributors · ODbL' : (p.sourceLicense === 'TomTom' ? ' · © TomTom' : '')) + (p.sourceUrl ? ' · <a href="' + esc(p.sourceUrl) + '" target="_blank" rel="noreferrer">Source record</a>' : '') + '</div>';
}

function renderPayments() {
  const host = $('paymentsList');
  if (!appState.payments?.length) { host.className = 'payments-list empty-state'; host.textContent = 'No payments recorded yet.'; return; }
  host.className = 'payments-list';
  host.innerHTML = appState.payments.map(p => '<div class="payment-row"><div><b>' + esc(p.business) + '</b><small>' + esc(new Date(p.receivedAt).toLocaleDateString()) + (p.reference ? ' · ' + esc(p.reference) : '') + '</small></div><div style="text-align:right"><strong>' + money(p.amount,p.currency) + '</strong><small>≈ ' + money(p.amountINR,'INR') + '</small></div></div>').join('');
}

$('loginForm').addEventListener('submit', async e => {
  e.preventDefault(); $('loginError').textContent = '';
  try { await api('login','POST',{password:$('ownerPassword').value}); $('ownerPassword').value=''; $('loginView').classList.add('hidden'); $('appView').classList.remove('hidden'); await refresh(); }
  catch (error) { $('loginError').textContent = error.message; }
});
$('logoutBtn').addEventListener('click', async () => { try { await api('logout','POST',{}); } catch {} $('appView').classList.add('hidden'); $('loginView').classList.remove('hidden'); });
$('refreshBtn').addEventListener('click', () => refresh().then(() => showToast('Workspace refreshed.')).catch(e => showToast(e.message,true)));

let pendingKeys=[], stopping=false, remaining=null;
const activeLead=b=>b?.checkId && !b.skip && !b.websiteUrl && !b.researchError &&
  b.researchReport?.verdict==='no_website_found' && !b.researchReport.possibleDomain &&
  !b.researchReport.incomplete && Date.now()-Date.parse(b.researchReport.researchAt)<86400000;

function renderDiscovery(){
  const host=$('discoveryResults');
  const cards=searchResults.map((b,i)=>{
    if(!activeLead(b))return '';
    const links=[];
    if(b.phone)links.push('<a href="tel:'+esc(b.phone)+'">'+esc(b.phone)+'</a>');
    if(b.email)links.push('<a href="mailto:'+esc(b.email)+'">'+esc(b.email)+'</a>');
    for(const u of b.socialLinks||[])links.push('<a target="_blank" rel="noreferrer" href="'+esc(u)+'">'+esc(new URL(u).hostname.replace(/^www\./,''))+' ↗</a>');
    const sources=b.researchReport.sources.map(s=>'<a target="_blank" rel="noreferrer" href="'+esc(s.url)+'">'+esc(new URL(s.url).hostname.replace(/^www\./,''))+' ↗</a>');
    return '<div class="business-card"><small style="color:var(--mint)">✓ No official website found</small><b>'+esc(b.name)+'</b><small>'+esc(b.address||b.city)+'</small><small class="contact-line">'+links.join(' · ')+'</small><details><summary>Review sources</summary><small class="discovery-evidence">'+sources.join(' · ')+'</small></details><div class="card-actions"><button class="button primary small" data-screen="'+i+'" '+(checking?'disabled':'')+'>'+(b.savedId?'Review prospect':'Save prospect')+'</button>'+(b.sourceUrl?'<a class="button ghost small" target="_blank" rel="noreferrer" href="'+esc(b.sourceUrl)+'">View map</a>':'')+'</div></div>';
  }).join('');
  host.className='discovery-results'+(cards?'':' empty-state');
  if(cards)host.innerHTML=cards;
  else host.textContent=checking?'Checking public sources…':'No qualifying matches yet. Check more listings or try another area.';
}
function controls(busy){
  checking=busy;
  for(const id of ['findLeads','batchStart','batchSize','searchCity','searchCountry','searchCategory','filterRequireContact','filterExcludeBrands'])$(id).disabled=busy;
  $('batchStop').disabled=!busy;
  $('qualifyResultsBtn').disabled=busy||!pendingKeys.length||remaining===0;
  renderDiscovery();
}
async function saveMatch(b){
  if(!activeLead(b))throw Error('Check expired. Search again.');
  if(!b.savedId){
    const result=await api('data','POST',{op:'createProspect',checkId:b.checkId});
    b.savedId=result.prospect.id;
  }
  selectedId=b.savedId;
  return b.savedId;
}
$('discoveryResults').addEventListener('click',async e=>{
  const button=e.target.closest('[data-screen]');
  if(!button||checking)return;
  const b=searchResults[Number(button.dataset.screen)];
  controls(true);
  try{
    await saveMatch(b);
    await refresh();
    $('factory').scrollIntoView({behavior:'smooth'});
  }catch(err){showToast(err.message,true)}
  finally{controls(false)}
});
function market(){
  return {city:$('searchCity').value.trim(),country:$('searchCountry').value.trim(),category:$('searchCategory').value,
    filters:{noWebsiteOnly:true,requireContact:$('filterRequireContact').checked,excludeBrands:$('filterExcludeBrands').checked}};
}
async function findLeads(build=false,more=false){
  if(checking||!$('discoveryForm').reportValidity())return;
  const query=market(),limit=Number($('batchSize').value);
  const status=$('discoveryStatus'),summary=$('discoveryAiStatus'),log=$('batchLog');
  const resume=more && JSON.stringify(query)===JSON.stringify(discoveryQuery);
  if(!resume){searchResults=[];pendingKeys=[];remaining=null}
  stopping=false;
  controls(true);
  log.replaceChildren();
  let checked=0,created=0,skipped=0,issue='';
  status.textContent='Searching '+query.city+'…';
  summary.textContent='Only businesses that pass all checks appear here.';
  async function generateMatch(b){
    const id=await saveMatch(b);
    status.textContent='Building a demo for '+b.name+'…';
    try{
      const result=await api('generate','POST',{prospectId:id});
      created++;
      const row=document.createElement('p');
      row.textContent=b.name+' · Drafts ready · '+(result.site.imageAssets.length?'Review photos':'Needs photos');
      log.append(row);
    }finally{await refresh()}
  }
  try{
    if(!resume){
      const data=await api('discover','POST',query);
      discoveryQuery=query;
      pendingKeys=data.pending||[];
      searchResults=(data.results||[]).filter(activeLead);
      $('mapFrame').src=data.mapUrl;
      renderDiscovery();
    }
    const cached=searchResults.length;
    if(build)for(const b of searchResults.slice(0,limit)){
      if(stopping)break;
      await generateMatch(b);
    }
    const checks=build?Math.max(0,limit-created):limit;
    while(!stopping && checked<checks && pendingKeys.length && remaining!==0){
      status.textContent='Checking listing '+(checked+1)+' of '+Math.min(checks,checked+pendingKeys.length)+' · '+searchResults.length+' matches';
      const data=await api('qualify','POST',{...query,listingKey:pendingKeys[0],matchesOnly:true});
      if(data.checkError)throw Error(data.checkError);
      pendingKeys.shift();
      checked++;
      remaining=data.remainingToday;
      const b=data.results?.[0];
      if(!activeLead(b)){skipped++;continue}
      searchResults.push(b);
      renderDiscovery();
      if(build)await generateMatch(b);
    }
    status.textContent=(stopping?'Stopped · ':'')+query.city+' · '+checked+' new checks · '+skipped+' excluded · '+cached+' recent matches';
  }catch(err){issue=err.message;status.textContent=issue}
  finally{
    controls(false);
    summary.textContent=searchResults.filter(activeLead).length+' qualifying matches'+(build?' · '+created+' demos · 0 messages sent':'')+
      (remaining===0?' · Daily check limit reached':remaining!=null?' · '+remaining+' checks left today':'')+
      (!pendingKeys.length&&!issue?' · No more listings in this search':'');
  }
}
$('discoveryForm').addEventListener('submit',e=>{e.preventDefault();return findLeads()});
$('batchStart').onclick=()=>findLeads(true);
$('qualifyResultsBtn').onclick=()=>findLeads(false,true);
$('batchStop').onclick=()=>{stopping=true;$('batchStop').disabled=true};

$('manualProspectForm').addEventListener('submit', async e => {
  e.preventDefault();
  const button = e.submitter; setBusy(button, true, 'Adding');
  try {
    const result=await api('qualify','POST',{auto:true,city:$('manualCity').value,
      country:$('manualCountry').value,category:$('manualCategory').value,manual:{
      name:$('manualName').value,email:$('manualEmail').value,phone:$('manualPhone').value,
      socialLinks:$('manualSocialLinks').value.split(',').map(x=>x.trim()).filter(Boolean),websiteUrl:$('manualWebsite').value}});
    const b=result.results?.[0];
    if(!b?.savedId)throw new Error(b?.researchError||b?.skip||'Already saved or excluded.');
    $('manualProspectForm').reset(); selectedId=b.savedId; await refresh();
    showToast('Prospect added to your pipeline.');
  } catch(error) { showToast(error.message,true); }
  finally { setBusy(button,false); }
});

$('prospectList').addEventListener('click', e => { const item=e.target.closest('[data-select]'); if(!item)return; selectedId=item.dataset.select; render(); });
$('selectedDetails').addEventListener('click', async e => {
  const button=e.target.closest('[data-action]'); if(!button)return;
  const p=selectedLead(); if(!p)return; const op=button.dataset.action;
  try {
    if(op==='research') {
      setBusy(button,true,'Researching online');
      const result = await api('research','POST',{prospectId:p.id});
      await refresh();
      const verdictText = result.report?.verdict === 'website_found' ? 'A likely official website was found.'
        : result.report?.verdict === 'no_website_found' ? 'No official website was found in the search evidence. Please review before confirming.'
        : 'Research was inconclusive. Review the evidence.';
      showToast(verdictText + ' ' + (result.remainingToday ?? '') + ' research runs left today.');
    } else if(op==='confirm-no-website') {
      if(!confirm('Confirm that you reviewed the AI evidence and independently checked that this business has no official website?')) return;
      const report = p.websiteResearch || {};
      const evidence = 'AI online research on ' + (report.researchAt || new Date().toISOString()) + ': ' +
        (report.summary || report.reason || 'No official website found in indexed web results.') +
        ' Sources: ' + (report.sources || []).map(item => item.url).join(' | ');
      await api('action','POST',{op:'updateWebsiteCheck',prospectId:p.id,status:'no_website_verified',websiteUrl:'',evidence});
      await refresh(); showToast('Website absence verified by owner. You can now generate a concept.');
    } else if(op==='save-contacts') {
      await api('action','POST',{
        op:'updateContactDetails',prospectId:p.id,
        email:$('contactEmail').value,phone:$('contactPhone').value,
        socialLinks:$('contactSocialLinks').value.split(',').map(value => value.trim()).filter(Boolean)
      });
      await refresh(); showToast('Contact details saved.');
    } else if(op==='verify-website') {
      await api('action','POST',{op:'updateWebsiteCheck',prospectId:p.id,status:$('verifyStatus').value,websiteUrl:$('verifyWebsiteUrl').value,evidence:$('verifyEvidence').value});
      await refresh(); showToast('Website verification saved.');
    } else if(op==='contact-basis') {
      await api('action','POST',{op:'setContactBasis',prospectId:p.id,reviewed:true,note:$('contactBasisNote').value});
      await refresh(); showToast('Contact review recorded.');
    } else if(op==='generate') {
      setBusy(button,true,'Generating'); const result=await api('generate','POST',{prospectId:p.id}); await refresh(); showToast('AI website generated. ' + result.remainingToday + ' generations left today.'); window.open(result.previewUrl,'_blank','noopener');
    } else if(op==='draft') {
      await api('action','POST',{op:'draftOutreach',prospectId:p.id}); await refresh(); showToast('Outreach draft prepared. It has not been sent.');
    } else if(op==='photos') {
      await api('action','POST',{op:'gallery',prospectId:p.id,urls:$('photoUrls').value.split(/\s+/).filter(Boolean)});
      await refresh(); showToast('Gallery updated.');
    } else if(op==='copy-dm') {
      await navigator.clipboard.writeText(p.dm); showToast('DM copied.');
    } else if(op==='copy-draft') {
      await navigator.clipboard.writeText(p.outreachDraft || ''); showToast('Draft copied.');
    } else if(op==='interested') {
      await api('action','POST',{op:'clientResponse',prospectId:p.id,response:'interested'}); await refresh(); showToast('Prospect marked interested.');
    } else if(op==='no-response') {
      await api('action','POST',{op:'clientResponse',prospectId:p.id,response:'no_response'}); await refresh(); showToast('No-response follow-up count updated.');
    } else if(op==='reject') {
      if(!confirm('This permanently suppresses this prospect from further outreach drafts. Continue?'))return;
      await api('action','POST',{op:'clientResponse',prospectId:p.id,response:'opt_out'}); await refresh(); showToast('Prospect suppressed.');
    } else if(op==='quote') {
      await api('action','POST',{op:'quote',prospectId:p.id,amount:$('quoteAmount').value,currency:p.currency,scope:'Responsive small-business website, up to five sections, enquiry call-to-action and one revision. Domain, hosting and additional integrations quoted separately.'});
      await refresh(); showToast('Quote saved. Share only after the client requests pricing.');
    } else if(op==='won') {
      await api('action','POST',{op:'markWon',prospectId:p.id}); await refresh(); showToast('Project marked accepted.');
    } else if(op==='payment') {
      await api('action','POST',{op:'payment',prospectId:p.id,amount:$('paymentAmount').value,currency:p.currency,inrRate:$('inrRate').value}); await refresh(); showToast('Received payment recorded.');
    } else if(op==='delivered') {
      await api('action','POST',{op:'delivered',prospectId:p.id}); await refresh(); showToast('Project marked delivered.');
    }
  } catch(error){showToast(error.message,true);}
  finally {setBusy(button,false);}
});

checkSession();
