/** How a ticket or epic is named in text: `#1107` for a GitHub id (`owner/repo#1107`), the key (`SHOP-41`) for Jira. */
export const labelOf = (id: string): string => {
  const i = id.lastIndexOf('#')
  return i < 0 ? id : id.slice(i)
}
