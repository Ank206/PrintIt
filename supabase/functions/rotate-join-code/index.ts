/// <reference path="../deno.d.ts" />
import {
  createServiceClient,
  handleCors,
  hmacSha256Hex,
  jsonResponse,
  loadPepperConfig,
  normalizeSecret12,
  verifyDaemonAuth,
} from '../_shared/security.ts';

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const body = (await req.json()) as {
      printer_id?: string;
      daemon_token?: string;
      new_secret_12?: string;
    };

    const printerId = body.printer_id || '';
    const daemonToken = body.daemon_token || '';
    const newSecret12 = body.new_secret_12 ? normalizeSecret12(body.new_secret_12) : null;

    if (!newSecret12) {
      return jsonResponse({ error: 'Invalid join code secret format.' }, 400);
    }

    const supabaseAdmin = createServiceClient();
    const authRes = await verifyDaemonAuth(supabaseAdmin, printerId, daemonToken);
    if (!authRes.ok) {
      return jsonResponse({ error: authRes.error }, authRes.status);
    }

    const pepperConfig = loadPepperConfig();
    const activePepper = pepperConfig.peppers[pepperConfig.currentVersion];
    const newHmac = await hmacSha256Hex(activePepper, newSecret12);

    const { error } = await supabaseAdmin.rpc('rpc_internal_rotate_join_code', {
      p_printer_id: printerId,
      p_new_join_code_hmac: newHmac,
      p_pepper_version: pepperConfig.currentVersion,
    });

    if (error) {
      if (error.code === '23505') {
        return jsonResponse(
          { error: 'Join code collision, please retry.', code: 'JOIN_CODE_COLLISION' },
          409
        );
      }
      return jsonResponse({ error: error.message || 'Failed to rotate join code.' }, 400);
    }

    return jsonResponse({
      success: true,
      pepper_version: pepperConfig.currentVersion,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    return jsonResponse({ error: message }, 500);
  }
});
