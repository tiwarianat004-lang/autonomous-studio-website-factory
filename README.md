# Autonomous Studio — AI Website Factory

An owner-only website-sales workspace. It helps you discover small businesses, review their web presence, generate a website concept with an AI model, share a token-protected preview, prepare an outreach draft, and manage quotes, delivery and recorded payments.

## Default pricing

New leads use US$300 in every market. Existing quotes remain unchanged.

## Quick start

Sign in, enter a city and country, select a category, and click Run batch. Keep the tab open. Start with one listing to check your provider configuration. Each listing uses TomTom and up to three Tavily searches plus extraction and Groq analysis. Each generated preview uses additional search, extraction and generation calls. Check your provider limits before increasing the batch size.

The batch saves confirmed identity matches with at least two source domains, a score of 75 or higher, a contact and no official website found. Review the evidence, photo rights, contact details, availability and prices before sharing. Use Review to open the prospect, replace or remove pictures in Update gallery and open the preview. Anyone with the link can view it for 14 days. Regenerating replaces the previous link. Email and social drafts are prepared automatically. No message is sent. If generation fails, retry from the saved prospect.

Run node pipeline.test.mjs to check qualification and draft rules.

These are starting quote amounts, not automatic commitments. Scope, hosting, domains, integrations, taxes and ongoing maintenance should be priced separately. The owner approves all quotes and client commitments.

## Current capabilities

- Owner password login and signed HTTP-only session cookie.
- Private prospect and payment state in Vercel Blob.
- User-initiated TomTom Search API business discovery by city and category, with optional filters for no website URL listed, a public phone number, and TomTom-listed brands.
- AI-assisted online website verification: three targeted Tavily web searches, extraction of up to three likely business website pages, and Groq Free tier evidence classification.
- Public business contact research from indexed sources: generic business email addresses, phone numbers and social profile URLs when they appear in the evidence.
- AI research labels a business as website found, no website found in searched evidence, or uncertain.
- TomTom not listing a website is not proof that none exists.
- Stores available business phone numbers and manually researched email/social links on prospect records.
- AI-generated category-aware website content and design theme using Groq Free tier.
- New previews use category-specific research, a photo carousel, expandable menu or service details and floating contact links. A monogram appears if images are unavailable. Review all photos and their sources before use.
- Server-rendered responsive website concept with a 14-day private preview URL.
- Contact-basis review and personalised outreach draft generation (draft only; no automatic email sending).
- Interested / no-response / opt-out status, maximum two no-response follow-up records.
- Quotes, won projects, payment ledger and INR revenue calculation.
- Daily website-generation quota.

## Important limitations

This is an operational pilot, not a fully unattended sales agent. The app does not currently send email, schedule automated follow-ups, process card payments, provision customer domains, or publish a customer's final production site. It creates and hosts a review preview on the app's domain. Do not represent a draft as a finished customer site until the business has approved its facts, content, assets and scope.

Business discovery uses the TomTom Search API and is user-initiated; it is not a worldwide bulk crawler. The embedded map still uses OpenStreetMap tiles and carries OpenStreetMap attribution. The standard TomTom POI Search response may include business phone and website fields, but does not provide email or social-profile links in this integration. The AI research step uses Tavily Search and Extract to find evidence from the indexed web; Groq Free tier performs the reasoning and classification. The AI provider is configured without Vercel AI Gateway billing. Discovery results can be AI-qualified directly in batches before the owner chooses which ones to save as prospects. A missing website URL from TomTom or from an individual search is not proof that no site exists; the research agent distinguishes a likely website, no website found in searched evidence, and uncertain, and always requires owner review. Cafe website generation makes one additional targeted menu/photo research pass through Tavily Search and Extract; it uses extracted images from identified business pages only as preview material pending the business's reuse approval. TomTom has separate POI-details products for richer content, and availability depends on the account's entitlement.

Use a lawful, relevant contact basis for any business outreach. Respect country-specific marketing/privacy laws and all opt-outs. The app prepares a draft but does not send it.

## Local development

Requirements: Node.js 22+ and npm.

```bash
npm install
npm run dev
```

This uses `vercel dev`; install the Vercel CLI if it is not already available:

```bash
npm install --global vercel
vercel login
vercel link
vercel dev
```

Open the local URL printed by Vercel CLI. On local HTTP, the production Secure cookie may need a local-only override during development; do not remove `Secure` from production cookies.

## Deploy to Vercel

1. Push this folder to a private GitHub repository.
2. Import the repository into the Vercel project `autonomous-studio-ai`.
3. Keep Node.js 22 and the Mumbai (`bom1`) function region.
4. Link the private Vercel Blob store `autonomous-studio-private` to the project. Vercel must provide `BLOB_READ_WRITE_TOKEN` to server functions.
5. Configure the environment variables listed below for Preview and Production.
6. Deploy and verify `/`, `/api/me`, login, one business search, website generation, and token-protected preview.

## Environment variables

| Variable | Purpose |
|---|---|
| `OWNER_PASSWORD_SALT` | 32-byte random salt encoded as hex |
| `OWNER_PASSWORD_HASH` | scrypt hash (64 bytes, hex) of the owner password |
| `SESSION_SECRET` | Long random secret for signing session cookies |
| `GROQ_API_KEY` | Secret API key from the Groq Free tier; no Vercel AI Gateway payment method is used |
| `GROQ_MODEL` | Groq model, default `openai/gpt-oss-20b` (Free-tier rate limits apply) |
| `MAX_WEBSITE_GENERATIONS_PER_DAY` | Daily generation guard; default 8 |
| `TAVILY_API_KEY` | Tavily Search and Extract API key for evidence-backed website/contact research |
| `MAX_LEAD_RESEARCH_PER_DAY` | Daily online research guard; default 8 (each run performs up to three searches and one small extraction batch) |
| `BLOB_READ_WRITE_TOKEN` | Added by the linked private Vercel Blob store |
| `MAP_TILE_URL` | Optional map tile URL; default OpenStreetMap tiles |

Generate owner credentials with:

```bash
npm run credentials
```

Copy the generated values into Vercel Environment Variables. The password is shown once in the terminal; save it in a password manager. Never commit `.env` files or credentials.

## API overview

- `POST /api/login` — owner login
- `POST /api/logout` — logout
- `GET /api/me` — session status
- `GET /api/data` — owner prospect / payment data
- `POST /api/data` — create prospect
- `POST /api/discover` — user-initiated city/category search
- `POST /api/qualify` — AI-research the next batch of TomTom discovery matches directly, without first saving them as prospects
- `POST /api/research` — targeted web research and AI website/contact assessment for one selected prospect
- `POST /api/generate` — generate an AI website concept
- `POST /api/action` — verify, draft, record reply, quote, payment and delivery
- `GET /api/preview/:slug?token=...` — expiring private website preview

## Security notes

- Prospect records are stored in private Blob storage. Never expose its token to browser code.
- Preview links contain a random bearer token and expire after 14 days. Treat them as shareable secrets.
- Password hashes, session secrets and integration credentials must only exist in server-side environment variables.
- The in-memory login throttle is best-effort on serverless deployments. Add a durable rate limiter / edge security rule before broad public production use.
- Add monitoring, backups and a persistent audit trail before operating at scale.
