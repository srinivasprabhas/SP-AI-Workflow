// Returns the items on a 1-based page.
export function paginate(items, page, perPage) {
  const start = page * perPage
  return items.slice(start, start + perPage)
}
