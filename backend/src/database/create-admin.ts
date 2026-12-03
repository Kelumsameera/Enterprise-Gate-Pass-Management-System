// First administrator setup. Prints a one-time link; no password is ever typed or stored here.
// Usage: npm run admin:create -- <username> "<full name>"
import { passwordLink } from '../modules/auth.ts';
import { newUser } from '../services/access.ts';
import { audit } from '../services/audit.ts';
import { c, client, nextId, tx } from './db.ts';

const [username, name] = process.argv.slice(2);
if (!username || !name) {
  console.error('Usage: npm run admin:create -- <username> "<full name>"');
  process.exit(1);
}
try {
  const link = await tx(async (t) => {
    const role = await c.roles.findOne({ key: 'SUPER_ADMIN' }, t.o);
    if (!role) throw new Error('Run "npm run migrate" first.');
    const u = newUser({ _id: await nextId('users'), username, displayName: name, roleIds: [role._id] });
    await c.users.insertOne(u, t.o);
    await audit(t, null, 'user.create_admin_cli', 'user', u._id, { username });
    return passwordLink(t, u._id, 24);
  });
  console.log(`Open this link within 24 hours to set the password:\n${link}`);
} catch (e: any) {
  console.error(e.code === 11000 ? 'That username already exists.' : e.message);
  process.exitCode = 1;
}
await client.close();
process.exit();
