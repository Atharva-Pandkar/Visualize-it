import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const CACHE_TTL_MS = 10 * 60 * 1000;
const COMMIT_LIMIT = 30;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function github(path: string) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Visualize-it" },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.message || `GitHub returned ${response.status}`;
    throw new Error(message);
  }
  return body;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Use POST." }, 405);

  try {
    const { owner, repo, mode = "activity", path } = await request.json();
    if (typeof owner !== "string" || typeof repo !== "string"
      || !/^[\w.-]{1,100}$/.test(owner) || !/^[\w.-]{1,100}$/.test(repo)) {
      return json({ error: "Enter a valid public GitHub owner and repository." }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) return json({ error: "Supabase function is not configured." }, 500);
    const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
    const fullName = `${owner.toLowerCase()}/${repo.toLowerCase()}`;

    if (mode === "file-history") {
      if (typeof path !== "string" || !path.length || path.length > 1000) {
        return json({ error: "A valid repository file path is required." }, 400);
      }
      const { data: cached } = await supabase.from("repository_file_history").select("commits, fetched_at")
        .eq("full_name", fullName).eq("path", path).maybeSingle();
      if (cached && Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS) return json(cached.commits);

      const commits = await github(`/repos/${owner}/${repo}/commits?path=${encodeURIComponent(path)}&per_page=5`);
      const { error } = await supabase.from("repository_file_history").upsert({
        full_name: fullName, path, commits, fetched_at: new Date().toISOString(),
      });
      if (error) throw new Error(`Could not cache file history: ${error.message}`);
      return json(commits);
    }

    if (mode !== "activity") return json({ error: "Unknown request mode." }, 400);
    const { data: cached } = await supabase.from("repository_activity_snapshots").select("commits, files, truncated, fetched_at")
      .eq("full_name", fullName).maybeSingle();
    if (cached && Date.now() - Date.parse(cached.fetched_at) < CACHE_TTL_MS) {
      return json({ commits: cached.commits, files: cached.files, truncated: cached.truncated });
    }

    const recent = await github(`/repos/${owner}/${repo}/commits?per_page=${COMMIT_LIMIT + 1}`);
    if (!recent.length) return json({ commits: [], files: [], truncated: false });
    const head = recent[0].sha;
    const base = recent[Math.min(COMMIT_LIMIT, recent.length - 1)].sha;
    const comparison = await github(`/repos/${owner}/${repo}/compare/${base}...${head}`);
    const commits = recent.slice(0, COMMIT_LIMIT).map((item: any) => ({
      sha: item.sha,
      message: item.commit.message.split("\n")[0],
      author: item.author?.login || item.commit.author?.name || "Unknown author",
      date: item.commit.author?.date || item.commit.committer?.date,
      url: item.html_url,
    }));
    const files = (comparison.files || []).map((file: any) => ({
      path: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
      url: file.blob_url,
    }));
    const truncated = files.length === 300;
    const snapshot = { commits, files, truncated };
    const { error } = await supabase.from("repository_activity_snapshots").upsert({
      full_name: fullName, ...snapshot, fetched_at: new Date().toISOString(),
    });
    if (error) throw new Error(`Could not cache repository activity: ${error.message}`);
    return json(snapshot);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Could not load GitHub activity." }, 502);
  }
});
