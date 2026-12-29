const DEFAULT_MODEL = 'openai/gpt-oss-20b';

async function requestGroq({
  prompt,
  temperature = 0.2,
  maxTokens = 1600,
  jsonMode = true
}) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    const error = new Error('Free AI is not configured yet. Add GROQ_API_KEY from your Groq Free account to Vercel Production, then redeploy. No Vercel AI Gateway credits are required.');
    error.statusCode = 503;
    throw error;
  }

  const model = process.env.GROQ_MODEL || DEFAULT_MODEL;
  let response;
  try {
    response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content: String(prompt || '')
          }
        ],
        temperature,
        max_completion_tokens: maxTokens,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        include_reasoning: false,
        reasoning_effort: 'low'
      }),
      signal: AbortSignal.timeout(25000)
    });
  } catch (cause) {
    const error = new Error('Could not reach the free Groq AI service. Check the deployment network and try again.');
    error.statusCode = 502;
    error.transient = true;
    error.cause = cause;
    throw error;
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const providerMessage = String(payload.error?.message || payload.message || '').replace(/[\\r\\n]+/g, ' ').slice(0, 240);
    const retryAfter = Number(response.headers.get('retry-after') || 0);
    const message = response.status === 401 || response.status === 403
      ? 'Groq rejected GROQ_API_KEY. Check the key in Vercel.'
      : response.status === 429
        ? 'Groq Free tier rate limit reached.' + (retryAfter > 0 ? ' Retry after about ' + retryAfter + ' seconds.' : ' Wait for the quota window to reset.') + (providerMessage ? ' Details: ' + providerMessage : '')
        : 'Groq AI request failed (HTTP ' + response.status + ').' + (providerMessage ? ' Details: ' + providerMessage : '');
    const error = new Error(message);
    error.transient = response.status === 429 || response.status >= 500;
    error.statusCode = response.status === 429 ? 429 : (response.status === 401 || response.status === 403 ? 502 : 502);
    throw error;
  }

  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    const error = new Error('Groq returned an empty response. Please retry once.');
    error.statusCode = 502;
    throw error;
  }
  return content;
}

async function requestGemini({prompt,temperature=0.2,maxTokens=1600,jsonMode=true}, key){
  const model=process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
  if(!/^[a-z0-9.-]+$/i.test(model)) throw new Error('Invalid GEMINI_MODEL setting.');
  let response;
  try {
    response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent',{
      method:'POST',
      headers:{'Content-Type':'application/json','x-goog-api-key':key},
      body:JSON.stringify({
        contents:[{role:'user',parts:[{text:String(prompt||'')}]}],
        generationConfig:{temperature,maxOutputTokens:maxTokens,...(jsonMode?{responseMimeType:'application/json'}:{})}
      }),
      signal:AbortSignal.timeout(18000)
    });
  } catch {
    throw Object.assign(new Error('Groq unavailable and Gemini timed out. Retry later.'),{statusCode:502});
  }
  if(!response.ok){
    const msg=response.status===429?'Both Groq and Gemini are rate limited. Retry later.':
      'Groq unavailable. Gemini returned HTTP '+response.status+'. Check GEMINI_API_KEY and GEMINI_MODEL in Vercel.';
    throw Object.assign(new Error(msg),{statusCode:response.status===429?429:502});
  }
  const payload=await response.json();
  const candidate=payload.candidates?.[0];
  const answer=candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text||'').join('').trim();
  if(!answer || (candidate.finishReason && candidate.finishReason!=='STOP'))
    throw Object.assign(new Error('Gemini did not return a complete response. Retry later.'),{statusCode:502});
  return answer;
}

export async function groqChat(options){
  const key=process.env.GEMINI_API_KEY?.trim();
  if(!process.env.GROQ_API_KEY && key) return requestGemini(options,key);
  try {return await requestGroq(options)}
  catch(error){
    if(!key || !error.transient) throw error;
    return requestGemini(options,key);
  }
}
