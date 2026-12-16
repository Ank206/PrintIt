/// <reference path="../deno.d.ts" />
import {
  createServiceClient,
  handleCors,
  hexToBytes,
  hmacSha256Hex,
  jsonResponse,
  loadPepperConfig,
  normalizeSecret12,
  sha256Hex,
} from '../_shared/security.ts';

Deno.serve(async (req: Request) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const body = (await req.json()) as {
      device_code?: string;
      secret_12?: string;
    };

    const deviceCodeBytes = body.device_code ? hexToBytes(body.device_code) : null;
    if (!deviceCodeBytes || deviceCodeBytes.length !== 32) {
      return jsonResponse({ error: 'Invalid device pairing code.' }, 400);
    }

    const secret12 = body.secret_12 ? normalizeSecret12(body.secret_12) : null;
    if (!secret12) {
      return jsonResponse({ error: 'Invalid join code secret format.' }, 400);
    }

    const deviceCodeHash = await sha256Hex(deviceCodeBytes);
    const pepperConfig = loadPepperConfig();
    const activePepper = pepperConfig.peppers[pepperConfig.currentVersion];
    const joinCodeHmac = await hmacSha256Hex(activePepper, secret12);

    const supabaseAdmin = createServiceClient();
    const { data, error } = await supabaseAdmin.rpc('rpc_internal_confirm_pairing', {
      p_device_code_hash: deviceCodeHash,
      p_join_code_hmac: joinCodeHmac,
      p_pepper_version: pepperConfig.currentVersion,
    });

    if (error) {
      if (error.code === '23505') {
        return jsonResponse(
          { error: 'Join code collision, please retry.', code: 'JOIN_CODE_COLLISION' },
          409
        );
      }
      return jsonResponse({ error: error.message || 'Pairing confirmation failed.' }, 400);
    }

    return jsonResponse({
      success: true,
      printer_id: data?.printer_id,
      pepper_version: pepperConfig.currentVersion,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    return jsonResponse({ error: message }, 500);
  }
});
