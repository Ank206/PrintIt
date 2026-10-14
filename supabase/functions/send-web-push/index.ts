/// <reference path="../deno.d.ts" />
// Supabase Edge Function: send-web-push
// Dispatches privacy-compliant Web Push notifications to subscribed users
// Handled by Deno runtime in Supabase Edge Functions

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY') || '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@printit.local';

interface PushRequest {
  type: 'job_status' | 'printer_alert';
  payload: {
    title: string;
    body: string;
    tag?: string;
    data?: Record<string, unknown>;
  };
  userIds: string[];
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const body: PushRequest = await req.json();

    if (!body.userIds || body.userIds.length === 0) {
      return new Response(JSON.stringify({ message: 'No target users specified' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 1. Fetch push subscriptions for target user IDs
    const { data: subscriptions, error: subError } = await supabase
      .from('push_subscriptions')
      .select('id, user_id, endpoint, p256dh, auth')
      .in('user_id', body.userIds);

    if (subError) {
      throw new Error(`Failed to fetch subscriptions: ${subError.message}`);
    }

    if (!subscriptions || subscriptions.length === 0) {
      return new Response(JSON.stringify({ message: 'No active push subscriptions found' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const payloadString = JSON.stringify(body.payload);
    const expiredSubIds: string[] = [];
    let sentCount = 0;

    // 2. Dispatch notifications
    for (const sub of subscriptions) {
      try {
        // Send Web Push request to the push service endpoint
        const response = await fetch(sub.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            TTL: '86400',
          },
          body: new TextEncoder().encode(payloadString),
        });

        if (response.status === 410 || response.status === 404) {
          // Push service reported subscription expired or unregistered
          expiredSubIds.push(sub.id);
        } else if (response.ok) {
          sentCount++;
        }
      } catch (sendErr) {
        console.error(`Failed to push to endpoint ${sub.endpoint}:`, sendErr);
      }
    }

    // 3. Prune expired subscriptions automatically
    if (expiredSubIds.length > 0) {
      await supabase.from('push_subscriptions').delete().in('id', expiredSubIds);
    }

    return new Response(
      JSON.stringify({
        success: true,
        dispatched: sentCount,
        pruned: expiredSubIds.length,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err.message || 'Internal server error' }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
});
