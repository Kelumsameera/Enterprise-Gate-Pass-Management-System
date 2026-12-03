# Security review

**By:** the developer, December 2026. **This is not an independent test.** Have one done before production.

| Area | How it was checked | Result |
|---|---|---|
| Sign-in, lockout, multi-factor, sessions | Automatic tests | Pass |
| Access between roles, departments, gates and people | Automatic tests | Pass |
| Own profile: other people's data, protected fields | Automatic tests | Pass |
| Passing the gate without approval, by any way of finding a pass | Automatic tests | Pass |
| Guardroom records used as passes, or put into approval | Automatic tests | Pass, after fixing defects (below) |
| Two people or servers acting at once | Automatic tests | Pass |
| New accounts: finding out who works here, taking over an account, skipping approval | Automatic tests | Pass |
| Google sign-in: forged, old and foreign answers | Automatic tests with a stand-in for Google | Pass. **Not tested with Google itself** |
| Uploads: disguised, damaged and oversized files | Automatic tests | Pass |
| History: change and deletion | Automatic tests with the restricted database rights, on a local MongoDB | Pass |
| HTTPS, proxy, containers, Atlas rights | Read only | **Not tested** |
| Penetration test | | **Not done** |

**Defects found and fixed in this version:**

- An administrator could create an approval workflow for guardroom records.
- An officer could complete a vehicle journey from the public server.
- The audit log kept visitors' ID numbers in plain text. Entries already written cannot be changed.

Open risks are listed under [Known limits](security.md#known-limits).
