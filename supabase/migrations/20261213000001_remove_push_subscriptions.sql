-- Migration: 20261213000001_remove_push_subscriptions.sql
-- Description: Drops unused push_subscriptions table after removing Deno Edge Functions & Web Push (DDR 0019).
-- Note: printer_events and supabase_realtime publication remain active for live in-app Realtime updates.

DROP TABLE IF EXISTS public.push_subscriptions CASCADE;
