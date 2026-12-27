/**
 * The repository releases come from.
 *
 * It was renamed from fastslack/kernl. GitHub redirects the old name to the
 * new one, never the other way round, so a build that only knew the new name
 * would find no releases until the rename happens. Both are tried, new first.
 */
export const GITHUB_REPO = "fastslack/lifekernl";
export const LEGACY_GITHUB_REPO = "fastslack/kernl";

/** Where to look for releases, in order. `KERNEL_UPDATE_REPO` replaces both. */
export function updateRepos(env: Record<string, string | undefined> = process.env): string[] {
  const override = env.KERNEL_UPDATE_REPO;
  return override ? [override] : [GITHUB_REPO, LEGACY_GITHUB_REPO];
}

/** GET `url(repo)` for each repository until one is not a 404. */
export async function fetchFromRepos<R extends { status: number }>(
  url: (repo: string) => string,
  get: (url: string) => Promise<R>,
): Promise<R> {
  const [first, ...rest] = updateRepos() as [string, ...string[]];
  let res = await get(url(first));
  for (const repo of rest) {
    if (res.status !== 404) break;
    res = await get(url(repo));
  }
  return res;
}
