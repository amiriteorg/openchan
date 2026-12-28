/**
 * The search filter "From": where pictures come from, in a few plain groups.
 * Shared by the server (which asks only those sources and reads only their
 * pictures from the index) and the app's filter row. A source in no group
 * shows only under "Everywhere".
 */
export const SOURCE_GROUPS = [
  {
    id: 'archives',
    label: 'Museums & archives',
    sources: ['met', 'cleveland', 'artic', 'vam', 'europeana', 'wellcome', 'nasa', 'archive', 'openi', 'wikimedia', 'mia', 'smithsonian', 'digitalnz', 'wikiart', 'openlibrary', 'nga', 'rumsey'],
  },
  { id: 'photos', label: 'Photos', sources: ['flickr', 'openverse', 'unsplash', 'pexels', 'pixabay', 'wallhaven', 'polyhaven'] },
  {
    id: 'art',
    label: 'Art & illustration',
    sources: ['arena', 'artstation', 'sketchfab', 'danbooru', 'safebooru', 'konachan', 'yandere', 'e621', 'derpibooru', 'furbooru', 'xbooru', 'gelbooru', 'rule34', 'deviantart', 'scryfall'],
  },
  { id: 'social', label: 'Social & boards', sources: ['mastodon', 'pixelfed', 'lemmy', 'misskey', 'bluesky', 'fourchan', 'desuarchive', 'openchan', 'redgifs'] },
  { id: 'nature', label: 'Nature', sources: ['inaturalist'] },
  { id: 'clips', label: 'GIFs & clips', sources: ['giphy', 'coub', 'peertube', 'redgifs'] },
] as const;

export type SourceGroupId = (typeof SOURCE_GROUPS)[number]['id'];

export const sourceGroup = (id: string | null | undefined) => SOURCE_GROUPS.find((g) => g.id === id);

export function inGroup(group: SourceGroupId | undefined, source: string): boolean {
  if (!group) return true;
  return (sourceGroup(group)?.sources as readonly string[] | undefined)?.includes(source) ?? true;
}
