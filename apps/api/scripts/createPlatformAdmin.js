// Create the FIRST platform admin (that's you). Run once per environment:
//   npm run create-platform-admin -w @trayline/api -- --email you@example.com --name "Your Name"
//
// Platform admins are never created through the API: if they were, one bug in
// a route could make anyone a platform admin. A script needs server access.
//
// No password is typed or printed here. The script prints a one-time
// "set your password" link (valid 30 minutes); open it to choose a password.
import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ROLES } from '@trayline/shared';
import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/lib/logger.js';
import { connectDb, disconnectDb } from '../src/db/connect.js';
import { Org, User } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { issueEmailToken, RESET_TTL_MS } from '../src/services/emailLinks.js';
import { PLATFORM_ORG_SLUG } from '../src/services/orgService.js';

const env = loadEnv();
const logger = createLogger(env);

const { values } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' } },
});
const args = z
  .object({ email: z.email().toLowerCase(), name: z.string().trim().min(1).max(80) })
  .safeParse(values);
if (!args.success) {
  logger.fatal('Usage: --email you@example.com --name "Your Name"');
  process.exit(1);
}
const { email, name } = args.data;

try {
  await connectDb(env.MONGODB_URI, logger);

  // Platform admins belong to a hidden "platform" org (every user needs an org).
  const platformOrg =
    (await Org.findOne({ slug: PLATFORM_ORG_SLUG })) ??
    (await Org.create({
      name: 'Trayline Platform',
      slug: PLATFORM_ORG_SLUG,
      type: 'other',
      status: 'active',
      openSignup: false,
      publicBrowsing: false,
    }));

  let user = await User.findOne({ orgId: platformOrg._id, email });
  if (user && user.role !== ROLES.PLATFORM_ADMIN) {
    throw new Error('That email exists in the platform org with another role');
  }
  if (!user) {
    user = await User.create({
      orgId: platformOrg._id,
      name,
      email,
      role: ROLES.PLATFORM_ADMIN,
      // Random, never shown: the real password is set through the link below.
      passwordHash: await hashPassword(randomBytes(32).toString('hex'), env.BCRYPT_ROUNDS),
      joinedVia: 'seed',
      emailVerified: true,
    });
    logger.info({ email }, 'Platform admin created');
  } else {
    logger.info({ email }, 'Platform admin already exists; issuing a new set-password link');
  }

  const token = await issueEmailToken({
    user,
    purpose: 'reset_password',
    ttlMs: RESET_TTL_MS,
    now: new Date(),
  });
  // eslint-disable-next-line no-console -- the operator must see this link in their terminal
  console.log(
    `\nSet your password within 30 minutes (works once):\n${env.WEB_URL}/reset-password?token=${token}\n` +
      `Then sign in at ${env.WEB_URL}/o/${PLATFORM_ORG_SLUG}/login\n`,
  );
} catch (err) {
  logger.fatal({ err: { message: err.message } }, 'Could not create platform admin');
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
