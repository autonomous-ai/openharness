// Ranking v1: the more of the query a listing matches, the higher; newest first on a tie, then by id so a page
// never reorders between two requests.
export function rankV1(matches) {
  return [...matches].sort((a, b) =>
    b.text - a.text || Date.parse(b.listing.listedAt) - Date.parse(a.listing.listedAt) || a.listing.id.localeCompare(b.listing.id))
}
