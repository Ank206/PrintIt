/// <reference path="../deno.d.ts" />
import {
  createServiceClient,
  getClientIp,
  handleCors,
  hmacSha256Hex,
  isUserEmailConfirmed,
  jsonResponse,
  loadPepperConfig,
  normalizeSecret12,
} from '../_shared/security.ts';

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!jwt) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const supabaseAdmin = createServiceClient();
    const { data: userData, error: authErr } = await supabaseAdmin.auth.getUser(jwt);
    if (authErr || !userData?.user) {
      return jsonResponse({ error: 'Invalid or expired session.' }, 401);
    }
    if (!isUserEmailConfirmed(userData.user)) {
      return jsonResponse({ error: 'Email confirmation required.' }, 403);
    }

    const body = (await req.json()) as { secret_12?: string };
    const secret12 = body.secret_12 ? normalizeSecret12(body.secret_12) : null;
    if (!secret12) {
      return jsonResponse({ error: 'Invalid join code or printer not found.' }, 400);
    }

    const pepperConfig = loadPepperConfig();
    const candidates = await Promise.all(
      Object.entries(pepperConfig.peppers).map(async ([verStr, pepper]) => ({
        pepper_version: Number(verStr),
        join_code_hash: await hmacSha256Hex(pepper, secret12),
      }))
    );

    const clientIp = getClientIp(req);
    const { data, error } = await supabaseAdmin.rpc('rpc_internal_request_join', {
      p_user_id: userData.user.id,
      p_candidates: candidates,
      p_ip_address: clientIp,
    });

    if (error) {
      const msg = error.message || '';
      if (msg.toLowerCase().includes('rate limit')) {
        return jsonResponse({ error: msg }, 429);
      }
      return jsonResponse({ error: 'Invalid join code or printer not found.' }, 400);
    }

    return jsonResponse({
      success: true,
      status: data.status,
      printer_id: data.printer_id,
      printer_name: data.printer_name,
      public_key: data.public_key,
      key_fingerprint: data.key_fingerprint,
    });
  } catch (_err) {
    return jsonResponse({ error: 'Unable to process join request.' }, 500);
  }
});
