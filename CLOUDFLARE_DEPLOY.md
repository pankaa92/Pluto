# Deploying PLUTO to Cloudflare

This app is configured for **Cloudflare Workers with Static Assets** (`wrangler.toml` + `worker/index.ts`).

## 1. Authenticate with Cloudflare
```bash
npx wrangler login
```

## 2. Add your API key as a Cloudflare secret
```bash
npx wrangler secret put GEMINI_API_KEY
```
*(Optional fallback keys: `GROQ_API_KEY`, `OPENROUTER_API_KEY`)*

## 3. Build and deploy
```bash
npm run deploy:cf
```

To test locally with the Cloudflare runtime before deploying:
```bash
npm run cf:dev
```

## 4. Enable Firebase Sign-In on your Cloudflare domain
In **Firebase Console → Authentication → Settings → Authorized domains**, add your deployed domain (for example `pluto-personal-ai.<your-subdomain>.workers.dev` or your custom domain) so Google Sign-In and Firestore sync work on Cloudflare.
