/// <reference path="../deno.d.ts" />
import {
  createServiceClient,
  handleCors,
  isUserEmailConfirmed,
  jsonResponse,
} from '../_shared/security.ts';

const VAULT_BUCKET = Deno.env.get('PRINTIT_STORAGE_BUCKET') || 'print-job-vault';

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

    const body = (await req.json()) as { job_id?: string };
    const jobId = body.job_id || '';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(jobId)) {
      return jsonResponse({ error: 'Invalid job_id.' }, 400);
    }

    const { data: updated, error: updateErr } = await supabaseAdmin
      .from('print_jobs')
      .update({ status: 'cancelled' })
      .eq('id', jobId)
      .eq('user_id', userData.user.id)
      .eq('status', 'pending')
      .select('id, manifest_storage_path, file_storage_paths')
      .maybeSingle();

    if (updateErr) {
      console.error('cancel-print-job error:', updateErr.code, updateErr.message);
      return jsonResponse(
        { error: `Unable to cancel job: ${updateErr.message}` },
        500
      );
    }
    if (!updated) {
      return jsonResponse(
        { error: 'Cannot cancel job: not found, not yours, or already claimed.' },
        409
      );
    }

    const pathsToRemove = [
      updated.manifest_storage_path,
      ...(Array.isArray(updated.file_storage_paths) ? updated.file_storage_paths : []),
    ].filter((p): p is string => typeof p === 'string' && p.length > 0);

    if (pathsToRemove.length > 0) {
      await supabaseAdmin.storage.from(VAULT_BUCKET).remove(pathsToRemove);
    }

    await supabaseAdmin
      .from('storage_cleanup_queue')
      .update({ status: 'purged', purged_at: new Date().toISOString() })
      .eq('job_id', jobId);

    return jsonResponse({ success: true, status: 'cancelled', purged_count: pathsToRemove.length });
  } catch (_err) {
    return jsonResponse({ error: 'Unable to cancel print job.' }, 500);
  }
});
