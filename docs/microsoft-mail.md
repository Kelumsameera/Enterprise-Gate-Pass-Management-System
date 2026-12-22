# Email through Microsoft 365

Optional. The server signs in to Microsoft as an application (OAuth) and sends through Microsoft Graph over HTTPS. No mailbox password is stored, and it works while SMTP sign-in is switched off for the company. When these settings exist, `SMTP_URL` is not used.

The steps need an administrator of Microsoft 365. The examples use `gpms@example.com` as the sending mailbox.

## 1. Register the application

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com) and choose **App registrations > New registration**. Name it `GPMS Mail`, keep **Single tenant**, and leave the redirect address empty.
2. From **Overview**, copy the **Application (client) ID** and the **Directory (tenant) ID**.
3. Choose **Certificates & secrets > New client secret**. Copy the **Value** now: it is shown only once. Write the expiry date in the company calendar.
4. Open **Enterprise applications > GPMS Mail** and copy its **Object ID**. The object ID on the App registrations page is a different one and does not work in step 2.

Do not add the `Mail.Send` permission in Entra. It would let the application send as every person in the company.

## 2. Allow one mailbox only

In PowerShell, as a member of **Organization Management** in Exchange Online:

```powershell
Install-Module ExchangeOnlineManagement -Scope CurrentUser
Connect-ExchangeOnline
New-ServicePrincipal -AppId "<client ID>" -ObjectId "<enterprise application object ID>" -DisplayName "GPMS Mail"
New-ManagementScope -Name "GPMS Mailbox" -RecipientRestrictionFilter "PrimarySmtpAddress -eq 'gpms@example.com'"
New-ManagementRoleAssignment -App "<client ID>" -Role "Application Mail.Send" -CustomResourceScope "GPMS Mailbox"
```

Check it. The first command must show `InScope` as `True`, the second, with any other mailbox, as `False`:

```powershell
Test-ServicePrincipalAuthorization -Identity "<client ID>" -Resource "gpms@example.com"
Test-ServicePrincipalAuthorization -Identity "<client ID>" -Resource "someone.else@example.com"
```

Microsoft can take 30 minutes to 2 hours to apply the change.

## 3. Set up the server

Put the values into the server's `.env` (or the settings of the hosting service), then restart the API:

```
MAIL_FROM=gpms@example.com
MICROSOFT_TENANT_ID=
MICROSOFT_CLIENT_ID=
MICROSOFT_CLIENT_SECRET=
```

`MAIL_FROM` may also hold a name: `Gate Pass System <gpms@example.com>`. If the server has a firewall, allow HTTPS out to `login.microsoftonline.com` and `graph.microsoft.com`.

Then sign in as an administrator, open **Settings** and send a test email. Sent messages also appear in **Sent Items** of the mailbox.

## If it does not work

| Code | Cause |
|---|---|
| `AADSTS7000215` | Wrong client secret. Use its **Value**, not its ID |
| `AADSTS7000222` | The client secret has expired. Make a new one |
| `AADSTS700016`, `AADSTS90002` | Wrong client ID or tenant ID |
| `ErrorAccessDenied` | Step 2 is missing, or Microsoft has not applied it yet |
| `ErrorInvalidUser` | `MAIL_FROM` is not a mailbox of this company |

> Tested with a stand-in for Microsoft. It has not yet been tried with a real Microsoft 365 company.
