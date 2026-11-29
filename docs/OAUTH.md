# Sign in with Google and GitHub

Nebulix can sign people in with their Google or GitHub account. The buttons appear on the sign-in and sign-up screens
only when the provider is configured on the server.

## How it works

- `GET /api/oauth/<google|github>/start` sets a short signed cookie (state, PKCE verifier for Google, where to go) and
  sends the browser to the provider. `GET /api/oauth/<p>/callback` checks that cookie, exchanges the code on the server
  and reads the profile. Client secrets never reach the browser.
- An account is found by its linked provider id. A **verified** provider email also links to a Nebulix account whose
  own email is verified (never to an unverified one, which anybody could have typed). Otherwise a new account is created
  with a free username based on the provider name, the provider's verified email and no password.
- Accounts with two-step verification still need their 6-digit code after Google/GitHub (`POST /api/oauth/2fa`).
- Settings → Security → *Linked accounts*: link or unlink Google/GitHub. The last way to sign in cannot be unlinked;
  Google/GitHub-only accounts can set a first password without a current one. Deleting such an account asks for the
  username instead of a password.
- Mirror domains (`MIRROR_HOSTS`): providers only know the main domain's callback, so a sign-in started on a mirror runs
  on the main domain and comes back to the mirror with a one-time hand-off code (`/api/auth/handoff`).

## Setup

Callback URLs (replace the domain if `APP_ORIGIN` is different):

| Provider | Callback URL |
|---|---|
| Google | `https://nebulix.fly.dev/api/oauth/google/callback` |
| GitHub | `https://nebulix.fly.dev/api/oauth/github/callback` |

**GitHub:** github.com → Settings → Developer settings → OAuth Apps → *New OAuth App*. Homepage URL
`https://nebulix.fly.dev`, Authorization callback URL as above. Copy the Client ID and generate a client secret.

**Google:** console.cloud.google.com → APIs & Services → *OAuth consent screen* (External; app name, support email,
scopes `openid`, `email`, `profile`; publish it) → *Credentials* → *Create credentials* → *OAuth client ID* → Web
application, *Authorized redirect URIs* as above.

Then paste the client ID and secret in **Admin → Sign-in with Google / GitHub** (owner only). The tab shows the exact
callback URL to copy, the steps for each provider, and a **Test** button that asks the provider whether the ID and
secret are right (a made-up code must fail as "bad code", not as "bad client"). Keys saved there are stored in the
server's settings (`meta.oauth`), win over the environment and take effect at once, without a restart; the secret is
never sent back to the browser, only a masked hint.

Environment variables still work (they are used when nothing is saved in the panel):

```bash
flyctl secrets set -a nebulix GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=… GITHUB_CLIENT_ID=… GITHUB_CLIENT_SECRET=…
```

## Tests

`~/nebulix-node/tests/oauthmock.cjs` is a Node preload that fakes the Google/GitHub endpoints, so the whole flow runs on
a local server: `GOOGLE_CLIENT_ID=x GOOGLE_CLIENT_SECRET=y … node -r oauthmock.cjs server/index.js` with
`OAUTH_MOCK='{"google":{…},"github":{…},"githubEmails":[…]}'`.
