# Security

Report a vulnerability privately through GitHub's "Report a vulnerability" on this repository, not in an issue.

Watchkeeper's own defences: Argon2id passwords, sessions in HttpOnly cookies with a CSRF token, acknowledgement links
signed with HMAC that act only on POST (mail scanners open links), probe tokens stored as hashes, subscriber webhooks
limited to public addresses, CSV cells guarded against formula injection, and a strict Content Security Policy.
