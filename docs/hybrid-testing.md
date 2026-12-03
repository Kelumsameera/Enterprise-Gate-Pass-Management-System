# Two-server test

## Automatic

`npm test` starts several API servers on one computer, sharing one test database, and checks that:

- a pass requested and approved on one server is scanned on the other
- the public server refuses gate movements
- a password change or sign-out applies everywhere
- several servers send each notification once
- without the database nothing is approved, and work continues afterwards

It does not test a real network, HTTPS, Vercel or Atlas.

## By hand, after deployment

Use a test pass and note the result.

| # | Do this | Expected | Result |
|---|---|---|---|
| 1 | Request a pass on the public site, approve it in the factory | Both sites show it as ready within seconds | |
| 2 | Open **Scan and verify** on the public site | No movement can be recorded | |
| 3 | Scan the pass at the gate and record the exit | The public site shows the holder as outside | |
| 4 | Revoke a pass on the public site, then scan it | Refused | |
| 5 | Start a vehicle journey in the factory | Both sites show the same start reading | |
| 6 | Change your profile photo on one site | The other shows it | |
| 7 | Switch to Sinhala on one, sign in on the other | Sinhala there too | |
| 8 | Upload a document of almost 5 MB on the public site | It opens in the factory | |
| 9 | Open the API's own public address in a browser | Refused | |
