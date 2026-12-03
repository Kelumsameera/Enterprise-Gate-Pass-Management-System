# Sign in with Google

Optional. The Google buttons appear only after these steps. Signing in with a username and password works without them.

1. Open the [Google Cloud console](https://console.cloud.google.com/apis/credentials) with a company account and choose or create a project.
2. Fill in the **consent screen**. Choose **Internal** if the company uses Google Workspace, otherwise **External**.
3. Choose **Create credentials > OAuth client ID > Web application**.
4. Under **Authorised redirect URIs**, add one line for each address people use:
   - Development: `http://localhost:3000/api/v1/auth/google/callback`
   - Production: `https://<your address>/api/v1/auth/google/callback`
5. Put the two values into the server's `.env`, then restart the API:
   ```
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   ```

Google accepts only `localhost` or a public `https` name, not an IP address. With both a factory and a public server, use the same two values on both.

## What people can do

| Person | Steps |
|---|---|
| New | **Create an account > Use my Google account**, then wait for approval |
| Already has an account | Sign in with the password, then **My Profile > Connect Google account** |

A Google account never gives access by itself. HR or an administrator approves each person, and multi-factor sign-in still applies. Setting a password with a one-time link disconnects Google, so a stranger's Google account cannot stay connected.

> Tested with a stand-in for Google. It has not yet been tried with a real Google client.
