/* Read-only access to the Visualize-it Supabase cache (table `repos`, see supabase.sql).
   The MCP server never writes: the web app owns the cache. */
import { createClient } from "@supabase/supabase-js";

const COLUMNS = "full_name, url, description, stars, commit_sha, tree, graph";
const escapeLike = (text) => text.replace(/[\\%_]/g, "\\$&");

/**
 * @param {{ url?: string, key?: string, log?: (msg: string) => void }} options
 * @returns {{ enabled: boolean, getRepo: (fullName: string) => Promise<object | null> }}
 */
export function createCache({ url, key, log = () => {} }) {
  if (!url || !key) return { enabled: false, getRepo: async () => null };
  const db = createClient(url, key, { auth: { persistSession: false } });
  return {
    enabled: true,
    async getRepo(fullName) {
      const { data, error } = await db.from("repos").select(COLUMNS).ilike("full_name", escapeLike(fullName)).limit(1);
      if (error) {
        log(`Supabase read failed, using GitHub: ${error.message}`);
        return null;
      }
      return data && data.length ? data[0] : null;
    },
  };
}
