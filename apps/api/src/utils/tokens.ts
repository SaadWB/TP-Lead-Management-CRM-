import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/prisma';
import { config } from '../config';
import { UserRole } from '@crm/shared';

export interface TokenUserPayload {
  id: string;
  email: string;
  role: UserRole;
  name: string;
}

export function generateAccessToken(user: TokenUserPayload): string {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
    },
    config.jwtSecret,
    { expiresIn: (config.jwtExpiresIn as any) || '8h' } // 8-hour access token for unbroken CRM workday sessions
  );
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

const GRACE_WINDOW_MS = 2 * 60 * 1000;

export async function createRefreshToken(
  userId: string,
  options?: { ipAddress?: string; userAgent?: string },
  throwOnFailure = true
): Promise<string> {
  const rawToken = crypto.randomBytes(40).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

  // A refresh token that never reached the database silently breaks the session later
  // (the first refresh fails and the user is logged out), so retry and surface the failure.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await prisma.refreshToken.create({
        data: {
          tokenHash,
          userId,
          expiresAt,
          ipAddress: options?.ipAddress || null,
          userAgent: options?.userAgent ? options.userAgent.substring(0, 255) : null,
        },
      });
      break;
    } catch (err) {
      console.error(`[Tokens] Failed to store refresh token (attempt ${attempt}/3):`, (err as Error).message);
      if (attempt === 3) {
        if (throwOnFailure) throw err;
      } else {
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
  }

  return rawToken;
}

export async function rotateRefreshToken(
  rawToken: string,
  options?: { ipAddress?: string; userAgent?: string }
): Promise<{ newRefreshToken: string; userId: string } | null> {
  try {
    const tokenHash = hashToken(rawToken);
    const existing = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!existing) {
      return null;
    }

    // Token reuse & race-condition detection:
    // If token was revoked within the last 60 seconds, treat as concurrent refresh request from multiple client tabs
    if (existing.revokedAt !== null) {
      const revokedMs = new Date(existing.revokedAt).getTime();
      const timeSinceRevoke = Date.now() - revokedMs;

      if (timeSinceRevoke < GRACE_WINDOW_MS) {
        // Concurrent refresh from another tab / parallel request. Re-sending the revoked token
        // (old behaviour) put a dead token into the cookie; the NEXT refresh then looked like token
        // theft, revoked every session of the user and logged them out. Issue a fresh token instead.
        const freshToken = await createRefreshToken(existing.userId, options, true);
        return { newRefreshToken: freshToken, userId: existing.userId };
      }

      console.warn(`[Tokens] Revoked refresh token reused for user ${existing.userId}. Revoking all tokens.`);
      await prisma.refreshToken.updateMany({
        where: { userId: existing.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return null;
    }

    // Check expiration
    if (new Date() > existing.expiresAt) {
      await prisma.refreshToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });
      return null;
    }

    // Generate new rotated token
    const newRawToken = crypto.randomBytes(40).toString('hex');
    const newTokenHash = hashToken(newRawToken);
    const newExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    // Mark current token as revoked and track replacement
    await prisma.refreshToken.update({
      where: { id: existing.id },
      data: {
        revokedAt: new Date(),
        replacedByTokenHash: newTokenHash,
      },
    });

    // Save new token
    await prisma.refreshToken.create({
      data: {
        tokenHash: newTokenHash,
        userId: existing.userId,
        expiresAt: newExpiresAt,
        ipAddress: options?.ipAddress || null,
        userAgent: options?.userAgent ? options.userAgent.substring(0, 255) : null,
      },
    });

    return { newRefreshToken: newRawToken, userId: existing.userId };
  } catch (err) {
    // A database hiccup is NOT an invalid session. Returning null here used to log the user out
    // whenever MySQL dropped a connection during a refresh. Re-throw so the client gets a 5xx,
    // keeps its session and simply retries.
    console.error('[Tokens] Error during refresh token rotation:', (err as Error).message);
    throw err;
  }
}

export async function revokeAllUserRefreshTokens(userId: string): Promise<void> {
  try {
    await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  } catch (err) {
    console.error('[Tokens] Failed to revoke user tokens:', (err as Error).message);
  }
}

export async function revokeSingleRefreshToken(rawToken: string): Promise<void> {
  try {
    const tokenHash = hashToken(rawToken);
    await prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  } catch (err) {
    console.error('[Tokens] Failed to revoke single token:', (err as Error).message);
  }
}
