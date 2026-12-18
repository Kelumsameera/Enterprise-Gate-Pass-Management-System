# Security

## Controls

| Risk | Control |
|---|---|
| Stolen passwords | scrypt hashes; minimum 12 characters; lockout for 15 minutes after 5 failures; authenticator app, which can be made compulsory for administrators |
| Stolen sessions | HttpOnly, SameSite cookie, only its hash is stored; idle and maximum time limits; users can end their own sessions |
| Cross-site requests | CSRF token and Origin check on every change |
| Script injection | React escaping and a per-page Content Security Policy |
| Query injection | Input is checked against a strict schema, and text is never run as a query |
| Reading other people's data | Every query is limited by role, department, gate and ownership; records outside your scope look as if they do not exist |
| Guessing a number at the gate | Finding a pass by employee, vehicle or pass number never authorises it. The usual checks run again, the officer confirms identity, and the way it was found is recorded |
| Guardroom records used as passes | They are never approved and do not let anyone through |
| Profile photos seen by others | Only the owner, security officers and people who may see employee records can open them. A photo someone added themselves is marked as not checked |
| Taking over an account through its email | A new address must be confirmed with a code |
| Strangers asking for accounts | A request gives no access until HR or an administrator approves it. The reply never shows whether an employee number exists. HR can give only the Employee role |
| Forged Google sign-ins | State, nonce and PKCE are checked for each sign-in. Only a connected and approved account gets in, and multi-factor sign-in still applies |
| Locked out of the system | The last active Super Admin cannot be removed |
| Self-approval | Refused by the API, including through delegation |
| Forged or copied QR codes | 256-bit random codes containing no personal data; checked against the server each time; replaceable; a used movement cannot be repeated |
| Harmful uploads | PDF, PNG and JPEG only, checked by content. Photos are drawn again, which removes location and hidden data |
| Phone messages read by others | Only the title is sent, encrypted so that the push service cannot read it. Addresses are accepted only from the browser makers' own services and stored encrypted. A device gets nothing after its person signs out, is suspended, or someone else signs in on it |
| Altered history | Audit and movement records are append-only, and a keyed hash chain reveals changes made directly in the database |
| Leaked database | Visitor contacts, QR codes and authenticator secrets are encrypted with AES-256-GCM |
| Network snooping | HTTPS with TLS 1.3 only, in the supplied proxy settings; the database is reached over TLS |
| Over-powerful application account | The API's database account cannot remove collections or edit history |

The **Super Admin** role cannot approve requests or record gate movements. It can, however, manage accounts and roles, so review those changes in the audit log. One person can also hold extra permissions on top of their roles. Giving them needs both the right to manage users and the right to manage roles, and nobody can change their own or hand out administrative rights they lack.

## Secrets

`APP_KEY` protects encrypted data, QR codes and audit seals. Keep a copy in the company's password vault, separate from the backups. Without it, a restored system cannot read that data. Do not change it by hand: use the steps below.

### Phone messages (optional)

1. Run `npm run push:keys` once and put the two keys in the server settings as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`.
2. Set `VAPID_SUBJECT` to an address the push services may write to, for example `mailto:it@example.com`.
3. If the server has a firewall, allow HTTPS out to `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com` and `*.push.apple.com`.

The factory and the cloud server need the same keys. With new keys, everyone has to turn the messages on again. The site must use HTTPS.

### Changing `APP_KEY`

Change it when someone who should not have it may have seen it. Everyone is stopped for a few minutes.

1. Choose a quiet time. Stop **every** API server: the factory server and the cloud server use the same key.
2. Take a backup with `npm run db:backup`. It belongs to the old key.
3. Make a new key: `node -e "console.log(crypto.randomBytes(32).toString('base64'))"`.
4. On one computer, set `APP_KEY` to the new key, `APP_KEY_OLD` to the old one, and `MONGODB_URI` to an **owner** account. The application's own account may not change audit seals.
5. Run `npm run key:rotate`. It checks every encrypted value and the whole audit chain, and changes nothing. If it reports an audit record that does not match its seal, stop and find out why first.
6. Run `npm run key:rotate -- --apply`. If it is interrupted, run it again: it continues where it stopped.
7. Put the new key on every server, remove `APP_KEY_OLD`, start the servers, and choose **Check integrity** in the audit log.
8. Take a new backup. Keep the old key in the vault until the last backup made with it is deleted.

People stay signed in, and printed QR codes, authenticator apps and stored contact numbers keep working.

## Review results

- Automated tests cover sign-in, lockout, MFA, CSRF, access between departments and gates, uploads, self-approval, replay, simultaneous actions and audit tampering. They run with the restricted database rights.
- The review was done by the developer. **An independent penetration test has not been done** and is advised before production.

## Known limits

- Whoever approves a new account must make sure it is the right person, by asking for the request number.
- Uploaded files are scanned for viruses only when `CLAMAV_URL` points to a ClamAV server. Files stored before that are checked afterwards. An infected one goes into quarantine: nobody can open it, an incident is opened, and an administrator can delete it under **Settings, System health**. A file wrongly reported as infected cannot be released; upload a new copy instead.
- Personal data is kept until a [retention policy](data-retention.md) is agreed.
- The company has not approved storing its records in MongoDB Atlas.

## If something looks wrong

1. Suspend the account under **Users and roles**. This ends its sessions.
2. Revoke affected passes, or replace their QR codes.
3. Open **Audit log** and choose **Check integrity**.
4. Keep the server logs. Each error message includes a request ID that appears in them.
