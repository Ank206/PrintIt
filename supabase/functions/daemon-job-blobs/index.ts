/// <reference path="../deno.d.ts" />
import {
  createServiceClient,
  handleCors,
  jsonResponse,
  verifyDaemonAuth,
} from '../_shared/security.ts';

const VAULT_BUCKET = Deno.env.get('PRINTIT_STORAGE_BUCKET') || 'print-job-vault';
const SIGNED_URL_TTL_SECONDS = 60;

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
      job_id?: string;
      action?: 'sign_download' | 'purge';
    };

    const printerId = body.printer_id || '';
    const daemonToken = body.daemon_token || '';
    const jobId = body.job_id || '';
    const action = body.action || 'sign_download';

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(jobId)) {
      return jsonResponse({ error: 'Invalid job_id.' }, 400);
    }

    const supabaseAdmin = createServiceClient();
    const authRes = await verifyDaemonAuth(supabaseAdmin, printerId, daemonToken);
    if (!authRes.ok) {
      return jsonResponse({ error: authRes.error }, authRes.status);
    }

    // Strictly read storage paths from the DB job row — never accept paths from request body
    const { data: job, error: jobErr } = await supabaseAdmin
      .from('print_jobs')
      .select('id, printer_id, status, manifest_storage_path, file_storage_paths')
      .eq('id', jobId)
      .eq('printer_id', printerId)
      .maybeSingle();

    if (jobErr) {
      console.error('print_jobs lookup error:', jobErr.code, jobErr.message);
      return jsonResponse(
        { error: `Job lookup failed: ${jobErr.message}`, code: jobErr.code || 'DB_ERROR' },
        500
      );
    }
    if (!job) {
      return jsonResponse({ error: 'Job not found for printer.' }, 404);
    }

    if (action === 'sign_download') {
      if (job.status !== 'claimed' && job.status !== 'printing') {
        return jsonResponse({ error: 'Job is not in an active claimed/printing state.' }, 409);
      }

      const { data: manifestSign, error: manifestSignErr } = await supabaseAdmin.storage
        .from(VAULT_BUCKET)
        .createSignedUrl(job.manifest_storage_path, SIGNED_URL_TTL_SECONDS);

      if (manifestSignErr || !manifestSign?.signedUrl) {
        return jsonResponse({ error: 'Failed to generate signed manifest URL.' }, 500);
      }

      const filePaths: string[] = Array.isArray(job.file_storage_paths) ? job.file_storage_paths : [];
      const fileUrls: string[] = [];
      for (const path of filePaths) {
        const { data: fSign, error: fErr } = await supabaseAdmin.storage
          .from(VAULT_BUCKET)
          .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
        if (fErr || !fSign?.signedUrl) {
          return jsonResponse({ error: 'Failed to generate signed file URL.' }, 500);
        }
        fileUrls.push(fSign.signedUrl);
      }

      return jsonResponse({
        success: true,
        expires_in: SIGNED_URL_TTL_SECONDS,
        manifest_url: manifestSign.signedUrl,
        file_urls: fileUrls,
      });
    }

    if (action === 'purge') {
      if (!['printed', 'failed', 'cancelled', 'expired'].includes(job.status)) {
        return jsonResponse({ error: 'Cannot purge blobs for non-terminal job.' }, 409);
      }

      const pathsToRemove = [
        job.manifest_storage_path,
        ...(Array.isArray(job.file_storage_paths) ? job.file_storage_paths : []),
      ].filter((p): p is string => typeof p === 'string' && p.length > 0);

      if (pathsToRemove.length > 0) {
        await supabaseAdmin.storage.from(VAULT_BUCKET).remove(pathsToRemove);
      }

      await supabaseAdmin
        .from('storage_cleanup_queue')
        .update({ status: 'purged', purged_at: new Date().toISOString() })
        .eq('job_id', jobId);

      return jsonResponse({ success: true, purged_count: pathsToRemove.length });
    }

    return jsonResponse({ error: 'Unsupported action.' }, 400);
  } catch (_err) {
    return jsonResponse({ error: 'Unable to process blob request.' }, 500);
  }
});
