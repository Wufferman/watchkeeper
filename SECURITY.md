# Security

Report a vulnerability privately through GitHub's "Report a vulnerability" on this repository, not in an issue.

Watchkeeper's own defences: Argon2id passwords, sessions in HttpOnly cookies with a CSRF token, acknowledgement links
signed with HMAC that act only on POST (mail scanners open links), probe tokens stored as hashes, subscriber webhooks
limited to public addresses, CSV cells guarded against formula injection, and a strict Content Security Policy.

## Dependencies

Every package in the image is code somebody else can change, so there are as few as possible. What Node has built in
(SQLite, Argon2id) or takes little code (cookies, security headers, rate limits, serving files, sending email) is not taken from a
package. Kept are the parts where a mistake of our own would be worse than the dependency: signing and sign-in tokens
(`jose`), the PostgreSQL driver, Fastify and React.

For those that remain:

- `pnpm-lock.yaml` fixes the exact version and hash of every package, in development, CI and the Docker image, and
  `packageManager` in `package.json` the hash of pnpm itself.
- A release is not installed until it is a week old (`minimumReleaseAge`): hijacked ones are mostly found within days.
  For an urgent security fix, list the package under `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`.
- pnpm refuses a release with weaker proof of who published it than earlier ones (`trustPolicy`), dependencies from git
  or a web address (`blockExoticSubdeps`), and install scripts of packages not listed in `onlyBuiltDependencies`.
- GitHub Actions are fixed to a commit and Docker base images to a digest. Dependabot proposes the updates.
