import { getDb } from '@repo/db';
import { AppError } from '@repo/shared';
import { NextResponse } from 'next/server';
import { getAccountSettingsSummary } from '@/lib/account-settings';
import { handleApiError } from '@/lib/api-error';
import { requireApiSession } from '@/lib/auth-guards';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const active = await requireApiSession(request.headers);
    const summary = await getAccountSettingsSummary(getDb(), active.user.id);

    if (!summary) {
      throw AppError.unauthorized('Session user no longer exists.');
    }

    return NextResponse.json(
      { user: summary },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
        },
      },
    );
  } catch (error) {
    return handleApiError(error, { route: '/api/me', method: 'GET' });
  }
}
