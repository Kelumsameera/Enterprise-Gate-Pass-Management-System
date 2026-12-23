# MongoDB Atlas

Get approval before storing company records outside the company. Only test data is there now.

## Cluster

1. Create a project and a cluster in an approved region. Choose a plan that includes backups for real use.
2. **Network Access:** add only the fixed addresses of your servers. Never allow access from anywhere (`0.0.0.0/0`).
3. **Database Access:** create these accounts, each with its own long random password.

   | Account | Rights | Used for |
   |---|---|---|
   | Owner | `dbOwner` on `GatePassesManagementSystem` | Installing and updating. Keep it in the password vault, not on the server |
   | Application | The role made below | `MONGODB_URI` on the servers |
   | Backup | `read` on `GatePassesManagementSystem`, and `readWrite` on its collection `system_status` | `MONGODB_BACKUP_URI` |

4. Make the application's role. This prints a command for the [Atlas CLI](https://www.mongodb.com/docs/atlas/cli/current/):
   ```bash
   npm run db:role
   ```
   Run it once with production settings, so it names the production database. The role cannot change or delete history. The command itself has not been tried on Atlas; the same rights are tested on a local MongoDB.

## Connect

Put the address from **Connect > Drivers** into `MONGODB_URI` in `.env`. Write special characters in the password in URL form, for example `@` as `%40`. Then run `npm run db:check`.

## Databases

| `NODE_ENV` | Database |
|---|---|
| `production` | `GatePassesManagementSystem` |
| `development` | `GatePassesManagementSystem_dev` |
| `test` | `GatePassesManagementSystem_test`, only on this computer |

Any other combination is refused, so test commands cannot reach production data.
