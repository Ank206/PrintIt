-- Migration: 20261010000004_create_notifications_and_realtime.sql
-- Description: Push subscriptions, printer hardware events, Realtime publication, and notification routing

-- ============================================================================
-- 1. Push Subscriptions Table
-- ============================================================================
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint ON push_subscriptions(endpoint);

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;

-- RLS: Users can only manage their own push subscriptions
CREATE POLICY "Users can select own push subscriptions"
    ON push_subscriptions
    FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own push subscriptions"
    ON push_subscriptions
    FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own push subscriptions"
    ON push_subscriptions
    FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own push subscriptions"
    ON push_subscriptions
    FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id);

-- ============================================================================
-- 2. Printer Hardware Events Table (Jams, Out of Paper, Offline)
-- ============================================================================
CREATE TABLE IF NOT EXISTS printer_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    printer_id UUID NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN ('paper_jam', 'out_of_paper', 'door_open', 'offline', 'resumed', 'low_ink')),
    severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error')),
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_printer_events_printer_id ON printer_events(printer_id);
CREATE INDEX IF NOT EXISTS idx_printer_events_created_at ON printer_events(created_at DESC);

ALTER TABLE printer_events ENABLE ROW LEVEL SECURITY;

-- RLS: Printer owners and approved members can read events
CREATE POLICY "Printer members and owners can read printer events"
    ON printer_events
    FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM printers p
            WHERE p.id = printer_events.printer_id AND p.owner_id = auth.uid()
        )
        OR EXISTS (
            SELECT 1 FROM printer_members pm
            WHERE pm.printer_id = printer_events.printer_id
              AND pm.user_id = auth.uid()
              AND pm.status = 'approved'
        )
    );

-- RLS: Only daemon or printer owner can insert events
CREATE POLICY "Daemon or owner can insert printer events"
    ON printer_events
    FOR INSERT
    TO authenticated
    WITH CHECK (
        (auth.jwt() -> 'app_metadata' ->> 'printer_id' = printer_id::text)
        OR EXISTS (
            SELECT 1 FROM printers p
            WHERE p.id = printer_events.printer_id AND p.owner_id = auth.uid()
        )
    );

-- ============================================================================
-- 3. Realtime Publication
-- ============================================================================
-- Enable Postgres Changes for print_jobs and printer_events
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND tablename = 'print_jobs'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE print_jobs;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND tablename = 'printer_events'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE printer_events;
    END IF;
END $$;

-- ============================================================================
-- 4. RPC: Report Printer Hardware Event
-- ============================================================================
CREATE OR REPLACE FUNCTION rpc_report_printer_event(
    p_printer_id UUID,
    p_event_type TEXT,
    p_severity TEXT,
    p_message TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_caller_printer_id TEXT;
    v_is_owner BOOLEAN;
    v_event_id UUID;
BEGIN
    -- Authenticate daemon token or owner
    v_caller_printer_id := auth.jwt() -> 'app_metadata' ->> 'printer_id';
    
    SELECT EXISTS (
        SELECT 1 FROM printers WHERE id = p_printer_id AND owner_id = auth.uid()
    ) INTO v_is_owner;

    IF (v_caller_printer_id IS NULL OR v_caller_printer_id <> p_printer_id::text) AND NOT v_is_owner THEN
        RAISE EXCEPTION 'Unauthorized: Caller is not authorized to report events for printer %', p_printer_id;
    END IF;

    -- Validate parameters
    IF p_event_type NOT IN ('paper_jam', 'out_of_paper', 'door_open', 'offline', 'resumed', 'low_ink') THEN
        RAISE EXCEPTION 'Invalid event type: %', p_event_type;
    END IF;

    IF p_severity NOT IN ('info', 'warning', 'error') THEN
        RAISE EXCEPTION 'Invalid severity: %', p_severity;
    END IF;

    -- Insert event
    INSERT INTO printer_events (printer_id, event_type, severity, message)
    VALUES (p_printer_id, p_event_type, p_severity, p_message)
    RETURNING id INTO v_event_id;

    RETURN jsonb_build_object(
        'success', true,
        'event_id', v_event_id,
        'printer_id', p_printer_id,
        'event_type', p_event_type
    );
END;
$$;

-- Revoke from public, grant to authenticated
REVOKE ALL ON FUNCTION rpc_report_printer_event(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION rpc_report_printer_event(UUID, TEXT, TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION rpc_report_printer_event(UUID, TEXT, TEXT, TEXT) TO authenticated;
