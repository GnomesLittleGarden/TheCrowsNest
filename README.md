# Seedspiracy Grow Journal (Netlify edition)

Live grow clocks, watering reminders, photo evidence and private notes.
Visitors read it. Only you (with your password) can add or delete anything.

- Website: `public/`
- Backend: `netlify/functions/api.mjs` (one Netlify Function)
- Your data and photos: Netlify Blobs (built into Netlify, nothing to set up)

## Put it live (about 10 minutes)

1. **Put this folder on GitHub.** Create a new private repo and upload everything
   in this folder (not `node_modules`, it isn't included).
2. **Netlify > Add new site > Import an existing project**, pick that repo.
   Leave build settings alone: `netlify.toml` already has them.
3. **Set your password.** Site configuration > Environment variables > add
   `ADMIN_PASSWORD` with a long password. Then Deploys > Trigger deploy > Deploy site,
   so the function picks it up. Until you do this, login is switched off.
4. **Use your domain.** Site configuration > Domain management > add your domain.
   If it's currently attached to another Netlify site, remove it there first.
   HTTPS is automatic.
5. Open your site, click **Eyes only**, log in, then open **Site settings** and add
   your YouTube channel link, tagline and email signup link.

Command line instead of GitHub:

    npm install -g netlify-cli
    netlify login
    netlify init
    netlify env:set ADMIN_PASSWORD "your long password"
    netlify deploy --prod

Please deploy with GitHub or the CLI. Drag-and-drop deploys may not install the
function's dependency.

## Things to know

- **Free plan limits.** Netlify's free plan has a monthly credit allowance that
  functions and storage draw from. Photos are cached hard (a year, in browsers and
  Netlify's CDN) and the public data is cached for 30 seconds, so a visitor spike
  should mostly hit the cache. Check Netlify's Usage page after a big video.
- **No backup button yet.** Your journal lives in Netlify Blobs, not in GitHub.
  Don't rely on it as your only copy of photos you care about.
- **Log out everywhere:** change `ADMIN_PASSWORD` and redeploy.
- **Security:** login is rate limited (8 wrong tries per 15 minutes), the session
  cookie is HttpOnly, uploads must be real images (5 MB max, photos are shrunk in your
  browser first), and private notes are only sent to a logged-in owner.

## Try it on your computer first (optional)

Install Node 18+, then in this folder:

    npm run local

Open http://localhost:3000. The first run prints a password. This preview keeps its own
data in a local `data/` folder, separate from your live site. (`npx netlify dev` also works.)
