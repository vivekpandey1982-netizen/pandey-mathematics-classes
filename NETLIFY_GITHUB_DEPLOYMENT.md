# PMC V13.3.2 — GitHub → Netlify deployment

This project is prepared for Netlify continuous deployment from a GitHub repository.
The Netlify configuration is in `netlify.toml` at the project root.

## What Netlify will do

On each production-branch push, Netlify will run:

```bash
python3 tools/build.py --target production --confirm-production-build
```

It will publish only:

```text
dist/production/public
```

The build script generates `firebase-env.js` from `config/firebase.production.json` and validates the project profile. The published frontend connects to the existing Firebase project `pandey-mathematics-classes`, with Functions region `asia-south2`.

`dist/` is intentionally ignored by Git. Netlify generates it during each build. The repository's source of truth remains `src/public` plus the project build tooling.

## One-time setup

1. Keep this entire project folder as the root of the Git repository. The `netlify.toml`, `tools/`, `src/`, and `config/` folders must remain at repository root.
2. Create a **private** GitHub repository and push the complete project contents to its default branch (normally `main`). Do not upload only `src/public` or only `dist/`.
3. In Netlify, choose **Add new project → Import an existing project → GitHub**, authorize Netlify to access the repository, and select this repository and production branch.
4. Netlify should read `netlify.toml`. Confirm the build command is `python3 tools/build.py --target production --confirm-production-build` and the publish directory is `dist/production/public`. Do not set a different base directory.
5. Start the first production deploy. Check the deploy log for `Built PMC V13.3.2 Player/Admin (production)`, Firebase project `pandey-mathematics-classes`, and the expected output directory.
6. After Netlify assigns the site's `*.netlify.app` hostname, add that exact hostname to **Firebase Console → Authentication → Settings → Authorized domains**. Add the final custom domain there too when one is connected.
7. Open the Netlify HTTPS URL and test student sign-in, the student portal, and the secure examination flow before sharing the URL with students.

## What this setup does not do

- It deploys the **static frontend only** to Netlify.
- It does not deploy Firebase Cloud Functions, Hosting, Firestore rules, indexes, or migrate data.
- The six V13.3.2 Cloud Functions are already deployed separately in `asia-south2`; later function changes still need a separate approved Firebase Functions deployment.
- It does not change Firebase Authentication authorized domains. That must be done after the Netlify hostname is known.
- The six backend endpoints use Firebase callable (`onCall`) functions. Firebase documents that callable functions allow CORS from all origins by default unless a CORS policy is explicitly set, so this package does not change backend CORS settings just for Netlify. Authentication still requires the exact Netlify hostname to be added to Firebase Authentication authorized domains.

## Important repository hygiene

- Keep `functions/.env.*`, service-account keys, private keys, passwords, and credentials out of Git. Do not commit any service-account JSON file.
- The Firebase web API key in `config/firebase.production.json` is a client configuration value, not a service-account credential. Keep Firestore rules and backend authorization checks as the security boundary.
- Do not deploy Firebase Hosting or Firestore rules as part of this Netlify workflow.

## Rollback

Netlify keeps prior deploys. If a new frontend deploy causes a problem, use Netlify's deploy history to restore the last known-good deploy. Do not roll back or redeploy Firebase Functions unless the backend itself changed and that action is separately approved.
