/**
 * Supabase returns at most 1,000 rows per request, so a shift sent to lots of temps
 * (or a weekly shift: every temp x every day) lost people off the end of the list.
 * Pass a function that builds the query (with a stable order) and this pages through all of it.
 */
export async function allRows<T>(build: () => { range: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }> }): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) break;
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}
