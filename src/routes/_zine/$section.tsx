import { createFileRoute, notFound } from "@tanstack/react-router";
import { MAGAZINE_SECTION_ALIASES } from "../-magazine";

export const Route = createFileRoute("/_zine/$section")({
  beforeLoad: ({ params }) => {
    let key = params.section;
    try {
      key = decodeURIComponent(key);
    } catch {
      /* keep raw segment */
    }
    if (!MAGAZINE_SECTION_ALIASES[key.toLowerCase()]) {
      throw notFound();
    }
  },
  component: () => null,
});
