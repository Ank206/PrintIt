declare namespace Deno {
  export const env: {
    get(key: string): string | undefined;
  };
  export function serve(handler: (req: Request) => Response | Promise<Response>): void;
}

declare module 'https://esm.sh/@supabase/supabase-js@2' {
  export interface SupabaseClient {
    auth: {
      getUser(jwt?: string): Promise<{
        data: { user: { id: string; email?: string; email_confirmed_at?: string | null; confirmed_at?: string | null } | null };
        error: { message: string } | null;
      }>;
    };
    from(table: string): any;
    rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: any; error: { message: string; code?: string } | null }>;
    storage: {
      from(bucket: string): {
        createSignedUrl(path: string, expiresIn: number): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
        remove(paths: string[]): Promise<{ data: unknown; error: { message: string } | null }>;
      };
    };
  }

  export function createClient(
    url: string,
    key: string,
    options?: Record<string, unknown>
  ): SupabaseClient;
}
