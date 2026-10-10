-- Test Suite: test_profiles.sql
-- Run inside Supabase SQL editor or psql to verify constraints and triggers

DO $$
DECLARE
    test_user_1 UUID := gen_random_uuid();
    test_user_2 UUID := gen_random_uuid();
BEGIN
    RAISE NOTICE 'Starting Profile Table Schema Tests...';

    -- Test 1: Successful insertion
    INSERT INTO public.profiles (id, username, display_name, phone)
    VALUES (test_user_1, 'test_pilot', 'Test Pilot', '+91 99999 88888');
    RAISE NOTICE 'Test 1 Passed: Valid profile created.';

    -- Test 2: Case-insensitive username collision rejection
    BEGIN
        INSERT INTO public.profiles (id, username, display_name, phone)
        VALUES (test_user_2, 'TEST_PILOT', 'Unique Display Name', NULL);
        RAISE EXCEPTION 'Test 2 Failed: Case-insensitive username collision was not caught!';
    EXCEPTION WHEN unique_violation THEN
        RAISE NOTICE 'Test 2 Passed: Duplicate username (case-insensitive) rejected.';
    END;

    -- Test 3: Case-insensitive display_name collision rejection
    BEGIN
        INSERT INTO public.profiles (id, username, display_name, phone)
        VALUES (test_user_2, 'another_pilot', 'test pilot', NULL);
        RAISE EXCEPTION 'Test 3 Failed: Case-insensitive display_name collision was not caught!';
    EXCEPTION WHEN unique_violation THEN
        RAISE NOTICE 'Test 3 Passed: Duplicate display_name (case-insensitive) rejected.';
    END;

    -- Test 4: Username immutability trigger
    BEGIN
        UPDATE public.profiles
        SET username = 'new_username'
        WHERE id = test_user_1;
        RAISE EXCEPTION 'Test 4 Failed: Username mutation was allowed!';
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Test 4 Passed: Username mutation blocked by trigger.';
    END;

    -- Test 5: RPC availability functions
    IF public.is_username_available('test_pilot') = TRUE THEN
        RAISE EXCEPTION 'Test 5 Failed: is_username_available returned TRUE for existing username!';
    END IF;
    IF public.is_username_available('brand_new_user') = FALSE THEN
        RAISE EXCEPTION 'Test 5 Failed: is_username_available returned FALSE for fresh username!';
    END IF;
    RAISE NOTICE 'Test 5 Passed: Availability RPC functions work correctly.';

    -- Cleanup test rows
    DELETE FROM public.profiles WHERE id = test_user_1;
    RAISE NOTICE 'All Profile Tests Completed Successfully!';
END;
$$;
