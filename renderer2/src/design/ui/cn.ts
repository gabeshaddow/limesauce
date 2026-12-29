import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// tailwind-merge needs to know our token font sizes are sizes, not colors,
// or `text-caption text-dim` would drop one of them.
const merge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['micro', 'caption', 'body', 'lead', 'section', 'heading', 'title', 'stat', 'headline', 'display'] }],
    },
  },
})

/** Join class names; later Tailwind utilities win over earlier ones. */
export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs))
}
