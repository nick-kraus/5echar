import {
  generateReadableSignupCode, generateRecoveryCode, normalizeSignupCode, RECOVERY_WORD_COUNT
} from './crypto.js';
import { ApiError, buildCorsHeaders, jsonResponse, errorResponse } from './http.js';
import { ensureSchema } from './schema.js';
import { getAuthenticatedToken } from './auth.js';
import { handlePublicAuth, handleAccountAuth } from './routes/auth.js';
import { handleAdmin } from './routes/admin.js';
import { handleCampaigns, handleCharacters, handleInvites } from './routes/campaigns.js';

export async function handleRequest(request, env) {
  const corsHeaders = buildCorsHeaders(request, env);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return errorResponse('Invalid URL.', 400, corsHeaders);
  }

  const ctx = {
    request,
    env,
    url,
    pathname: url.pathname.replace(/\/+$/, '') || '/',
    method: request.method.toUpperCase(),
    corsHeaders,
    ok: (data, status = 200) => jsonResponse(data, status, corsHeaders),
    token: null
  };

  try {
    await ensureSchema(env?.DB);
    const publicRes = await handlePublicAuth(ctx);
    if (publicRes) return publicRes;

    if (!ctx.pathname.startsWith('/api/')) throw new ApiError('Not found.', 404);
    ctx.token = await getAuthenticatedToken(request, env);
    if (!ctx.token) throw new ApiError('Authentication required or token expired/revoked.', 401);

    for (const handler of [handleAccountAuth, handleAdmin, handleCampaigns, handleCharacters, handleInvites]) {
      const res = await handler(ctx);
      if (res) return res;
    }

    throw new ApiError('Endpoint not found.', 404);
  } catch (err) {
    if (err instanceof ApiError) {
      return errorResponse(err.message, err.status, corsHeaders, err.extra);
    }
    console.error('Worker error:', err);
    return errorResponse('Internal server error.', 500, corsHeaders);
  }
}

export { generateReadableSignupCode, generateRecoveryCode, normalizeSignupCode, RECOVERY_WORD_COUNT };

export default {
  fetch: handleRequest
};
