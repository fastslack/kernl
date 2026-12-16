export interface FeedRow {
  id: string; name: string; slug: string; category_id: string | null;
  category_name?: string | null; category_icon?: string | null;
  feed_url: string; status: string; quality_score: number; language: string;
}
export interface CategoryRow { id: string; name: string; icon: string; parent_id?: string | null; sort_order?: number; }

/**
 * Strip the "Parent/" prefix from a child category's display name. The
 * tree's indentation already shows the relationship, so duplicating it in
 * the label would just be noise. Roots and the virtual __uncat__ pass
 * through unchanged.
 */
export function displayCatName(cat: CategoryRow): string {
  if (cat.parent_id) {
    const slash = cat.name.indexOf('/');
    if (slash !== -1) return cat.name.slice(slash + 1);
  }
  return cat.name;
}
