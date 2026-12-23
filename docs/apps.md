# Windows, Android and other devices

People open **Get the app** on the sign-in page (`/download`). The page puts the choice for their device first.

| Device | What they get |
|---|---|
| Windows 10 and 11 | `GatePassSetup.exe`. Installs for the current user; no administrator is needed |
| Android 8 and newer | `GatePass.apk` |
| iPhone, iPad, Mac, Linux, ChromeOS | The web app, installed by the browser |

All of them show the same web app from the server. A new version of the system reaches everyone at once; the apps themselves rarely need an update. They store no records and need a connection.

## Build the two files

On a Windows computer with NSIS, Python with Pillow, a JDK and the Android SDK (platform 36):

```powershell
powershell -ExecutionPolicy Bypass -File apps\build.ps1 -Server https://gatepass.example.com -Version 1.0.0
```

- The server's address is fixed inside the files. **If the address changes, build them again, and people must install them again.**
- For a new version of the apps, use a higher `-Version`.
- The results are in `dist/apps`: the two files and `apps.json`, which the download page reads.

**Keep the folder `gate-pass-android-key` in your Windows user folder safe, and keep a copy in the company password vault.** Android accepts an update only when it is signed with the same key. Never put it in the project.

## Put them on the server

With the [Linux installation](../scripts/deploy/linux/setup.sh), copy the three files to `/var/www/gpms-apps/downloads`. On any other server, serve them at `/downloads/` over HTTPS. Without them the page only offers the installation by the browser.

## What people may see

- **Windows: "Windows protected your PC".** The setup is not signed with a paid certificate. Choose **More info**, then **Run anyway**. A code signing certificate removes the message.
- **Android: a question about unknown apps.** Allow the browser to install apps, then choose **Install**. Google Play Protect may also ask.
- **Windows without WebView2.** Windows 11 has it, and most Windows 10 computers too. Otherwise the app offers to open Microsoft's download page.

Push messages work in the browser and in the web app installed by it, not in the Windows and Android apps. "Sign in with Google" is refused by Google inside the Android app; use the username and password there.
