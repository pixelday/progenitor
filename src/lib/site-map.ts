import { getCollection } from 'astro:content';
import { legalPages, pages, type PageEntry } from './pages';
import { isoDate, recordHref } from './records';

export type PageGroup = { heading: string; pages: PageEntry[] };

/**
 * Every indexable page, in the groups the sitemap page and llms.txt show. Build time only:
 * it reads the collection, so no island may import this file.
 */
export async function siteMap(): Promise<PageGroup[]> {
  const records = (await getCollection('records'))
    .sort((a, b) => a.data.name.localeCompare(b.data.name))
    .map(({ id, data }) => ({
      path: recordHref(id),
      title: data.name,
      description: data.summary,
      updated: isoDate(data.updated),
    }));

  // Every fixed page without a group of its own, so a new registry entry needs no edit here.
  const grouped: PageEntry[] = [...legalPages, pages.sitemap];
  const main = Object.values(pages).filter((page) => !grouped.includes(page));

  return [
    { heading: 'Main pages', pages: main },
    { heading: 'Records', pages: records },
    { heading: 'Legal', pages: legalPages },
    { heading: 'More', pages: [pages.sitemap] },
  ];
}
